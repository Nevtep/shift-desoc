import type { Route } from "next";
import { getAbiItem, toFunctionSelector, type Abi, type Hex } from "viem";

import type { ActionTargetId } from "../actions/registry";

/** A privileged module call prepared by an admin screen and handed to the governance proposal builder. */
export type ModuleCallDraft = {
  targetId: ActionTargetId;
  /** The address the call was prepared for. The composer refuses the draft if the target now resolves elsewhere. */
  target?: string;
  functionName: string;
  args: unknown[];
  summary: string;
};

export const moduleCallDraftKey = (communityId: number) => `module-call-draft:${communityId}`;

export const buildModuleCallProposalHref = (communityId: number): Route =>
  `/communities/${communityId}/governance/proposals/new?template=module_call` as Route;

/** JSON that survives bigint arguments (tagged as {"$bigint":"123"}). */
export function serializeCallDraft(draft: ModuleCallDraft): string {
  return JSON.stringify(draft, (_key, value) => (typeof value === "bigint" ? { $bigint: value.toString() } : value));
}

export function parseCallDraft(raw: string | null): ModuleCallDraft | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw, (_key, value) =>
      value && typeof value === "object" && typeof value.$bigint === "string" ? BigInt(value.$bigint) : value
    ) as Partial<ModuleCallDraft>;
    if (!parsed || typeof parsed.targetId !== "string" || typeof parsed.functionName !== "string") return null;
    if (!Array.isArray(parsed.args)) return null;
    return {
      targetId: parsed.targetId as ActionTargetId,
      ...(typeof parsed.target === "string" ? { target: parsed.target } : {}),
      functionName: parsed.functionName,
      args: parsed.args,
      summary: typeof parsed.summary === "string" ? parsed.summary : "",
    };
  } catch {
    return null;
  }
}

/** Stores the prepared call for the governance proposal builder; false when storage is unavailable. */
export function persistModuleCallDraft(
  communityId: number,
  draft: ModuleCallDraft,
  storage: Pick<Storage, "setItem"> | null = typeof window === "undefined" ? null : window.sessionStorage
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(moduleCallDraftKey(communityId), serializeCallDraft(draft));
    return true;
  } catch {
    return false;
  }
}

/** Selector of `functionName` in `abi`; null when the function does not exist. */
export function resolveFunctionSelector(abi: Abi, functionName: string): Hex | null {
  try {
    const item = getAbiItem({ abi, name: functionName });
    if (!item || item.type !== "function") return null;
    return toFunctionSelector(item);
  } catch {
    return null;
  }
}

export type FieldKind = "text" | "number" | "bool" | "address" | "bytes32" | "uint";

export type FormFieldSpec = {
  name: string;
  label: string;
  kind: FieldKind;
  placeholder?: string;
  defaultValue?: string;
  help?: string;
  /** Closed list of values: rendered as a select; the chosen value is parsed with `kind`. */
  options?: Array<{ value: string; label: string }>;
};

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;

/** Parses one raw form value into the typed argument; throws a readable Error on invalid input. */
export function parseFieldValue(spec: FormFieldSpec, raw: string): unknown {
  const value = raw.trim();
  switch (spec.kind) {
    case "bool":
      return value === "true";
    case "address":
      if (!ADDRESS_RE.test(value)) throw new Error(`${spec.label}: expected a 0x address`);
      return value;
    case "bytes32":
      if (!BYTES32_RE.test(value)) throw new Error(`${spec.label}: expected 32 bytes (0x + 64 hex)`);
      return value;
    case "uint":
      if (!/^\d+$/.test(value)) throw new Error(`${spec.label}: expected a non-negative integer`);
      return BigInt(value);
    case "number":
      if (!/^\d+$/.test(value)) throw new Error(`${spec.label}: expected a non-negative integer`);
      return Number(value);
    default:
      return value;
  }
}

export function parseFormValues(specs: FormFieldSpec[], values: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const spec of specs) out[spec.name] = parseFieldValue(spec, values[spec.name] ?? spec.defaultValue ?? "");
  return out;
}
