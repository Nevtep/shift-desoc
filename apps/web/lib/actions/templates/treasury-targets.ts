import type { Abi } from "viem";

import adapterArtifact from "../../../abis/TreasuryAdapter.json" assert { type: "json" };
import guardArtifact from "../../../abis/TreasuryPolicyGuard.json" assert { type: "json" };
import paramControllerArtifact from "../../../abis/ParamController.json" assert { type: "json" };
import safeArtifact from "../../../abis/ISafe.json" assert { type: "json" };

/**
 * SHI-248 S10: the composer targets/signatures the treasury spend proposals and the emergency panel need.
 * `treasuryVault` (the Safe) and `treasuryPolicyGuard` are NOT yet `AllowlistTargetId`s: the parent adds them to
 * `lib/actions/allowlist.ts`, `target-resolution.ts` and `scripts/generate-draft-composer-allowlist.ts`, then regenerates
 * `allowlists/base-sepolia-v1*.json`. `requiredTreasuryAllowlistSignatures()` is the exact list the generator must emit.
 */
export type TreasuryComposerTarget = {
  targetId: "treasuryVault" | "treasuryPolicyGuard" | "treasuryAdapter" | "paramController";
  /** Key of the community module map that resolves the address (`treasuryVault` is the Safe; the guard is `TreasuryAdapter.guard()`). */
  moduleKey: string;
  label: string;
  abi: Abi;
  signatures: readonly string[];
};

export const TREASURY_COMPOSER_TARGETS: readonly TreasuryComposerTarget[] = [
  {
    targetId: "treasuryVault",
    moduleKey: "treasuryVault",
    label: "Treasury Safe",
    abi: safeArtifact.abi as Abi,
    signatures: ["execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)"],
  },
  {
    targetId: "treasuryPolicyGuard",
    moduleKey: "treasuryAdapter.guard()",
    label: "TreasuryPolicyGuard",
    abi: guardArtifact.abi as Abi,
    // pause() is a guardian direct call, never a proposal action.
    signatures: ["announceAdminOp(bytes32)", "cancelAdminOp(bytes32)", "unpause()"],
  },
  {
    targetId: "treasuryAdapter",
    moduleKey: "treasuryAdapter",
    label: "TreasuryAdapter",
    abi: adapterArtifact.abi as Abi,
    signatures: ["setCallAllowed(address,bytes4,bool)", "setCapBps(address,uint16)", "setDestinationAllowed(address,bool)", "setVaultAdapterAllowed(address,bool)"],
  },
  {
    targetId: "paramController",
    moduleKey: "paramController",
    label: "ParamController",
    abi: paramControllerArtifact.abi as Abi,
    signatures: ["setUint256(uint256,bytes32,uint256)"],
  },
];

export function requiredTreasuryAllowlistSignatures(): Record<TreasuryComposerTarget["targetId"], string[]> {
  return Object.fromEntries(TREASURY_COMPOSER_TARGETS.map((t) => [t.targetId, [...t.signatures]])) as Record<TreasuryComposerTarget["targetId"], string[]>;
}
