"use client";

import { useEffect, useState } from "react";
import { useAccount, usePublicClient } from "wagmi";
import type { Address } from "viem";

import accessManagerArtifact from "../abis/ShiftAccessManager.json" assert { type: "json" };
import type { EmergencyAuthority } from "../lib/treasury/emergency";

type ReadClient = { readContract(args: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown> };

/** `TreasuryPolicyGuard.TREASURY_GUARDIAN_ROLE` (contracts/libs/Roles.sol). */
export const TREASURY_GUARDIAN_ROLE = 18n;

const memberNow = (r: unknown): boolean | null => {
  // AccessManager.hasRole returns (isMember, executionDelay); the guard only honors delay 0.
  if (Array.isArray(r)) return r[0] === true && Number(r[1] ?? 0) === 0;
  return typeof r === "boolean" ? r : null;
};

/**
 * On-chain role reads for the emergency panel. `TreasuryPolicyGuard.pause()` is NOT `restricted`: it checks
 * `hasRole(0)` (ADMIN) or `hasRole(TREASURY_GUARDIAN_ROLE)` itself, so `canCall(wallet, guard, pause)` is always false.
 * Anything unreadable stays `null` (fail closed: the panel stays hidden).
 */
export async function readEmergencyAuthority(client: ReadClient, input: { accessManager: Address; guard: Address; wallet: Address }): Promise<EmergencyAuthority> {
  const abi = accessManagerArtifact.abi as readonly unknown[];
  const hasRole = (role: bigint) =>
    client.readContract({ address: input.accessManager, abi, functionName: "hasRole", args: [role, input.wallet] }).then(memberNow, () => null);
  const guardian = await hasRole(TREASURY_GUARDIAN_ROLE);
  const isAdmin = await client
    .readContract({ address: input.accessManager, abi, functionName: "ADMIN_ROLE" })
    .then((role) => hasRole(role as bigint), () => null);
  const canPause = guardian === true || isAdmin === true ? true : guardian === null || isAdmin === null ? null : false;
  return { canPause, isAdmin };
}

export function useTreasuryEmergencyAuthority(input: { accessManager?: Address; guard?: Address }): EmergencyAuthority {
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const [value, setValue] = useState<EmergencyAuthority>({ canPause: null, isAdmin: null });
  useEffect(() => {
    let cancelled = false;
    if (!address || !input.accessManager || !input.guard || !publicClient) {
      setValue({ canPause: null, isAdmin: null });
      return;
    }
    void readEmergencyAuthority(publicClient as unknown as ReadClient, { accessManager: input.accessManager, guard: input.guard, wallet: address }).then(
      (v) => !cancelled && setValue(v)
    );
    return () => {
      cancelled = true;
    };
  }, [address, input.accessManager, input.guard, publicClient]);
  return value;
}
