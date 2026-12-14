import { decodeFunctionData, getAbiItem, toFunctionSignature } from "viem";

import adapterArtifact from "../../abis/TreasuryAdapter.json" assert { type: "json" };
import safeArtifact from "../../abis/ISafe.json" assert { type: "json" };
import type { PreparedAction } from "../../components/drafts/draft-create-form";
import type { ActionTargetId } from "../actions/registry";
import type { parseSpendDraft } from "./draft";

type StoredAction = NonNullable<ReturnType<typeof parseSpendDraft>>[number];

/**
 * Turns the ordered Governor actions stored by the spend builder into composer rows.
 * The target address is already resolved in the stored action, so no module lookup is needed here.
 */
export function spendDraftToPreparedActions(actions: readonly StoredAction[]): PreparedAction[] {
  return actions.map((action) => {
    const isSpend = action.kind === "spend";
    const abi = (isSpend ? safeArtifact.abi : adapterArtifact.abi) as never;
    let functionSignature = isSpend ? "execTransaction(...)" : "unknown";
    let argsPreview: string[] = [];
    try {
      const decoded = decodeFunctionData({ abi, data: action.data }) as unknown as { functionName: string; args?: unknown[] };
      // The allowlist holds full signatures (name(types)); the bare function name never matches it.
      const item = getAbiItem({ abi, name: decoded.functionName, args: decoded.args } as never) as unknown;
      functionSignature = item ? toFunctionSignature(item as never) : decoded.functionName;
      argsPreview = (decoded.args ?? []).map((arg) => String(arg));
    } catch {
      // keep the raw fallback label; the calldata is still exact
    }
    return {
      targetId: (isSpend ? "treasuryVault" : "treasuryAdapter") as ActionTargetId,
      target: action.target,
      value: action.value,
      calldata: action.data,
      targetLabel: isSpend ? "Treasury Safe" : "TreasuryAdapter",
      functionSignature,
      argsPreview
    };
  });
}
