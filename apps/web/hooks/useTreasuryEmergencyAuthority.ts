"use client";

import { useEffect, useState } from "react";
import { useAccount, usePublicClient } from "wagmi";
import type { Address } from "viem";

import accessManagerArtifact from "../abis/ShiftAccessManager.json" assert { type: "json" };
import guardArtifact from "../abis/TreasuryPolicyGuard.json" assert { type: "json" };
import { resolveFunctionSelector } from "../lib/admin/module-call";
import type { EmergencyAuthority } from "../lib/treasury/emergency";

type ReadClient = { readContract(args: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown> };

/**
 * On-chain role reads for the emergency panel: `canCall(wallet, guard, pause())` for guardians and `hasRole(ADMIN_ROLE, wallet)`
 * for ADMIN. Anything unreadable stays `null` (fail closed: the panel stays hidden).
 */
export async function readEmergencyAuthority(client: ReadClient, input: { accessManager: Address; guard: Address; wallet: Address }): Promise<EmergencyAuthority> {
  const abi = accessManagerArtifact.abi as readonly unknown[];
  const selector = resolveFunctionSelector(guardArtifact.abi as never, "pause");
  const canPause = selector
    ? await client
        .readContract({ address: input.accessManager, abi, functionName: "canCall", args: [input.wallet, input.guard, selector] })
        .then((r) => (Array.isArray(r) ? r[0] === true : typeof r === "boolean" ? r : null), () => null)
    : null;
  const isAdmin = await client
    .readContract({ address: input.accessManager, abi, functionName: "ADMIN_ROLE" })
    .then((role) => client.readContract({ address: input.accessManager, abi, functionName: "hasRole", args: [role, input.wallet] }))
    .then((r) => (Array.isArray(r) ? r[0] === true : typeof r === "boolean" ? r : null), () => null);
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
