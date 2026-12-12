"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import { getAbiItem, toFunctionSelector, type Address, type Hex } from "viem";

import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "./useCommunityModules";
import { mapCanCallToDirectAuthority } from "./useValuableActionAuthorityMode";
import { SHIFT_ACCESS_MANAGER_ABI } from "../lib/deploy/compiled-abis";
import type { VerifierAdminAuthority } from "../components/verifiers/verifier-admin-panel";
import { buildModuleCallProposalHref, persistModuleCallDraft } from "../lib/admin/module-call";
import type { VerifierElectionCall } from "../lib/verifiers/admin";

const FUNCTIONS = ["setVerifierSet", "adjustVerifierPower", "banVerifiers", "unbanVerifier"] as const;

/** Selector of a VerifierElection function, from the compiled ABI (never a hand-written signature). */
export function verifierElectionSelector(functionName: (typeof FUNCTIONS)[number]): Hex | null {
  try {
    const item = getAbiItem({ abi: COMMUNITY_MODULE_ABIS.verifierElection, name: functionName });
    return item && item.type === "function" ? toFunctionSelector(item) : null;
  } catch {
    return null;
  }
}

const ALL = (status: VerifierAdminAuthority[(typeof FUNCTIONS)[number]]): VerifierAdminAuthority => ({
  setVerifierSet: status,
  adjustVerifierPower: status,
  banVerifiers: status,
  unbanVerifier: status
});

/** AccessManager `canCall(wallet, VerifierElection, selector)` for each admin function; fails closed. */
export function useVerifierAdminAuthority(communityId: number): VerifierAdminAuthority {
  const { address: wallet } = useAccount();
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const [authority, setAuthority] = useState<VerifierAdminAuthority>(ALL("unknown"));

  const election = modules?.verifierElection;
  const accessManager = modules?.accessManager;

  useEffect(() => {
    let cancelled = false;
    if (!wallet || !election || !accessManager || !publicClient) {
      setAuthority(ALL(wallet && modules ? "unavailable" : "unknown"));
      return;
    }
    setAuthority(ALL("unknown"));
    void Promise.all(
      FUNCTIONS.map(async (fn) => {
        const selector = verifierElectionSelector(fn);
        if (!selector) return [fn, "unavailable"] as const;
        try {
          const result = await publicClient.readContract({
            address: accessManager,
            abi: SHIFT_ACCESS_MANAGER_ABI,
            functionName: "canCall",
            args: [wallet, election, selector]
          });
          return [fn, mapCanCallToDirectAuthority(result)] as const;
        } catch {
          return [fn, "unavailable"] as const;
        }
      })
    ).then((pairs) => {
      if (!cancelled) setAuthority(Object.fromEntries(pairs) as VerifierAdminAuthority);
    });
    return () => {
      cancelled = true;
    };
  }, [wallet, election, accessManager, publicClient, modules]);

  return authority;
}

/** Simulates, signs and waits for a VerifierElection call; refreshes the roster queries afterwards. */
export function useVerifierElectionExecutor(communityId: number) {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { address: account } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const queryClient = useQueryClient();
  const election = modules?.verifierElection as Address | undefined;

  const execute = useCallback(
    async (call: VerifierElectionCall) => {
      if (!publicClient || !election) throw new Error("VerifierElection is not available for this community.");
      const request = {
        address: election,
        abi: COMMUNITY_MODULE_ABIS.verifierElection,
        functionName: call.functionName,
        args: call.args
      } as const;
      await publicClient.simulateContract({ ...request, account });
      const txHash = await writeContractAsync(request);
      await publicClient.waitForTransactionReceipt({ hash: txHash });
      // The indexer lags the chain: refresh the roster a few times instead of keeping shadow state.
      for (const delay of [2_000, 6_000, 12_000, 24_000]) {
        setTimeout(() => {
          void queryClient.invalidateQueries({ queryKey: ["verifier-roster", communityId] });
          void queryClient.invalidateQueries({ queryKey: ["verifier-readiness", communityId] });
        }, delay);
      }
      return { txHash };
    },
    [publicClient, election, account, writeContractAsync, queryClient, communityId]
  );

  return useMemo(() => ({ execute, chainId }), [execute, chainId]);
}

/**
 * Governance path for VerifierElection changes: stores the exact call as a `module_call` proposal draft
 * for the proposal builder. Available only when the community has a governor.
 */
export function useVerifierGovernanceProposal(communityId: number) {
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const available = Boolean(modules?.governor);
  const prepare = useCallback(
    (call: VerifierElectionCall, summary: string) =>
      persistModuleCallDraft(communityId, {
        targetId: "verifierElection",
        functionName: call.functionName,
        args: [...call.args],
        summary: summary.split("\n")[0]
      }),
    [communityId]
  );
  return { available, href: buildModuleCallProposalHref(communityId) as string, prepare };
}
