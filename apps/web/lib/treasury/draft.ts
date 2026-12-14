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

export function parseSpendDraft(raw: string | null): StoredAction[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw, reviver) as unknown;
    return Array.isArray(parsed) ? (parsed as StoredAction[]) : null;
  } catch {
    return null;
  }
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
