import { decodeFunctionData, type Address, type Hex } from "viem";

import adapterArtifact from "../../abis/TreasuryAdapter.json" assert { type: "json" };
import safeArtifact from "../../abis/ISafe.json" assert { type: "json" };
import { persistModuleCallDraft, type ModuleCallDraft } from "../admin/module-call";
import type { ActionTargetId } from "../actions/registry";
import type { TreasuryAction } from "./spend-builder";

/**
 * Composer target ids that the generated draft-composer allowlist and `AllowlistTargetId` must gain
 * (see lib/actions/templates/treasury-targets.ts). They are cast here so the existing single-call plumbing
 * (`persistModuleCallDraft`) can carry them without editing the shared allowlist types.
 */
const asTarget = (id: string) => id as ActionTargetId;

export const spendDraftKey = (communityId: number) => `treasury-spend-draft:${communityId}`;

type StoredAction = Pick<TreasuryAction, "kind" | "target" | "value" | "data" | "summary"> & { row?: number; inner?: { to: Address; data: Hex } };

const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? { $bigint: v.toString() } : v);
const reviver = (_k: string, v: unknown) =>
  v && typeof v === "object" && typeof (v as { $bigint?: unknown }).$bigint === "string" ? BigInt((v as { $bigint: string }).$bigint) : v;

/** Stores the ordered Governor actions of a treasury proposal; false when storage is unavailable. */
export function persistSpendDraft(
  communityId: number,
  actions: readonly StoredAction[],
  storage: Pick<Storage, "setItem"> | null = typeof window === "undefined" ? null : window.sessionStorage
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(spendDraftKey(communityId), JSON.stringify(actions, replacer));
    return true;
  } catch {
    return false;
  }
}

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const HEX = /^0x([0-9a-fA-F]{2})*$/;

function isStoredAction(v: unknown): v is StoredAction {
  if (!v || typeof v !== "object") return false;
  const a = v as Record<string, unknown>;
  const inner = a.inner as { to?: unknown; data?: unknown } | undefined;
  return (
    (a.kind === "spend" || a.kind === "allowDestination") &&
    typeof a.target === "string" && ADDR.test(a.target) &&
    typeof a.value === "bigint" &&
    typeof a.data === "string" && HEX.test(a.data) &&
    typeof a.summary === "string" &&
    (a.row === undefined || Number.isInteger(a.row)) &&
    (inner === undefined || (typeof inner.to === "string" && ADDR.test(inner.to) && typeof inner.data === "string" && HEX.test(inner.data)))
  );
}

/** Parses a stored draft; sessionStorage is not trusted, so any malformed entry rejects the whole draft. */
export function parseSpendDraft(raw: string | null): StoredAction[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw, reviver) as unknown;
    return Array.isArray(parsed) && parsed.every(isStoredAction) ? (parsed as StoredAction[]) : null;
  } catch {
    return null;
  }
}

/**
 * A draft is only used when it still points at THIS community's contracts: Safe executions go to the treasury Safe,
 * allowlist actions to the TreasuryAdapter, and nothing carries native value.
 */
export function validateSpendDraftTargets(actions: readonly StoredAction[], modules: { safe?: Address | null; adapter?: Address | null }): boolean {
  const same = (a: string, b?: string | null) => !!b && a.toLowerCase() === b.toLowerCase();
  return actions.every((a) => a.value === 0n && (a.kind === "spend" ? same(a.target, modules.safe) : same(a.target, modules.adapter)));
}

/** The composer's single-call representation of one treasury action. */
export function actionToModuleCallDraft(action: StoredAction): ModuleCallDraft | null {
  try {
    if (action.kind === "spend") {
      const call = decodeFunctionData({ abi: safeArtifact.abi as never, data: action.data }) as unknown as { functionName: string; args: unknown[] };
      return { targetId: asTarget("treasuryVault"), functionName: call.functionName, args: call.args, summary: action.summary };
    }
    const call = decodeFunctionData({ abi: adapterArtifact.abi as never, data: action.data }) as unknown as { functionName: string; args: unknown[] };
    return { targetId: asTarget("treasuryAdapter"), functionName: call.functionName, args: call.args, summary: action.summary };
  } catch {
    return null;
  }
}

/** Opens the composer prefilled with a guard call (e.g. `unpause()`), via the existing module-call draft. */
export function persistGuardCallDraft(
  communityId: number,
  call: { functionName: string; args: unknown[]; summary: string },
  storage?: Pick<Storage, "setItem"> | null
): boolean {
  const draft: ModuleCallDraft = { targetId: asTarget("treasuryPolicyGuard"), functionName: call.functionName, args: call.args, summary: call.summary };
  return storage === undefined ? persistModuleCallDraft(communityId, draft) : persistModuleCallDraft(communityId, draft, storage);
}
