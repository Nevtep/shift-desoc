"use client";

import type { Hex } from "viem";

import { COMMUNITY_MODULE_ABIS } from "./useCommunityModules";
import type { ModuleAdminConfig } from "./useModuleAdmin";
import { resolveFunctionSelector } from "../lib/admin/module-call";

const FUNCTIONS = ["setVerifierSet", "adjustVerifierPower", "banVerifiers", "unbanVerifier"] as const;

/**
 * VerifierElection admin wiring for `useModuleAdmin` (SHI-301): the wallet/timelock `canCall` reads, the
 * simulate-before-write executor and the proposal draft all come from the shared write-surface pattern.
 */
export const VERIFIER_ADMIN_CONFIG: ModuleAdminConfig<(typeof FUNCTIONS)[number]> = {
  moduleKey: "verifierElection",
  targetId: "verifierElection",
  abi: COMMUNITY_MODULE_ABIS.verifierElection,
  functions: FUNCTIONS,
  invalidate: ["verifier-roster", "verifier-readiness"],
};

/** Selector of a VerifierElection function, from the compiled ABI (never a hand-written signature). */
export function verifierElectionSelector(functionName: (typeof FUNCTIONS)[number]): Hex | null {
  return resolveFunctionSelector(COMMUNITY_MODULE_ABIS.verifierElection, functionName);
}
