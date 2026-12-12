"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import type { Abi, Address } from "viem";

import { useCommunityModules, type CommunityModules } from "./useCommunityModules";
import { mapCanCallToDirectAuthority, type ValuableActionDirectAuthorityStatus } from "./useValuableActionAuthorityMode";
import { buildModuleCallProposalHref, persistModuleCallDraft, resolveFunctionSelector } from "../lib/admin/module-call";
import type { ActionTargetId } from "../lib/actions/registry";
import { SHIFT_ACCESS_MANAGER_ABI } from "../lib/deploy/compiled-abis";

/** Which community module an admin screen drives, and how its queries refresh after a write. */
export type ModuleAdminConfig<F extends string> = {
  moduleKey: keyof CommunityModules & string;
  targetId: ActionTargetId;
  abi: Abi;
  functions: readonly F[];
  /** Query-key prefixes (without the community id) invalidated after a confirmed write. */
  invalidate: readonly string[];
};

export type ModuleCall = { functionName: string; args: readonly unknown[] };

const all = <F extends string>(fns: readonly F[], status: ValuableActionDirectAuthorityStatus) =>
  Object.fromEntries(fns.map((fn) => [fn, status])) as Record<F, ValuableActionDirectAuthorityStatus>;

/** AccessManager `canCall(wallet, module, selector)` for each admin function; fails closed. */
export function useModuleAdminAuthority<F extends string>(communityId: number, config: ModuleAdminConfig<F>) {
  const { address: wallet } = useAccount();
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const [authority, setAuthorityState] = useState(() => all(config.functions, "unknown"));
  // Keep the same object when nothing changed so a re-render never retriggers the effect below.
  const setAuthority = useCallback(
    (next: Record<F, ValuableActionDirectAuthorityStatus>) =>
      setAuthorityState((prev) => (config.functions.every((fn) => prev[fn] === next[fn]) ? prev : next)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const hasModules = Boolean(modules);
  const target = modules?.[config.moduleKey] as Address | undefined;
  const accessManager = modules?.accessManager;

  useEffect(() => {
    let cancelled = false;
    if (!wallet || !target || !accessManager || !publicClient) {
      setAuthority(all(config.functions, wallet && hasModules ? "unavailable" : "unknown"));
      return;
    }
    setAuthority(all(config.functions, "unknown"));
    void Promise.all(
      config.functions.map(async (fn) => {
        const selector = resolveFunctionSelector(config.abi, fn);
        if (!selector) return [fn, "unavailable"] as const;
        try {
          const result = await publicClient.readContract({
            address: accessManager,
            abi: SHIFT_ACCESS_MANAGER_ABI,
            functionName: "canCall",
            args: [wallet, target, selector]
          });
          return [fn, mapCanCallToDirectAuthority(result)] as const;
        } catch {
          return [fn, "unavailable"] as const;
        }
      })
    ).then((pairs) => {
      if (!cancelled) setAuthority(Object.fromEntries(pairs) as Record<F, ValuableActionDirectAuthorityStatus>);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallet, target, accessManager, publicClient, hasModules]);

  return authority;
}

/** Simulates, signs and waits for a module call; refreshes indexer-backed queries a few times afterwards. */
export function useModuleExecutor<F extends string>(communityId: number, config: ModuleAdminConfig<F>) {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { address: account } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const queryClient = useQueryClient();
  const target = modules?.[config.moduleKey] as Address | undefined;

  const execute = useCallback(
    async (call: ModuleCall) => {
      if (!publicClient || !target) throw new Error("This module is not available for this community.");
      const request = { address: target, abi: config.abi, functionName: call.functionName, args: call.args } as never;
      await publicClient.simulateContract({ ...(request as object), account } as never);
      const txHash = await writeContractAsync(request);
      await publicClient.waitForTransactionReceipt({ hash: txHash });
      // The indexer lags the chain: refresh a few times instead of keeping shadow state.
      for (const delay of [2_000, 6_000, 12_000, 24_000]) {
        setTimeout(() => {
          for (const key of config.invalidate) void queryClient.invalidateQueries({ queryKey: [key, communityId] });
        }, delay);
      }
      return { txHash };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [publicClient, target, account, writeContractAsync, queryClient, communityId]
  );

  return useMemo(() => ({ execute, chainId }), [execute, chainId]);
}

/** Governance path: stores the exact call as a `module_call` proposal draft; needs a community governor. */
export function useModuleGovernanceProposal(communityId: number, targetId: ActionTargetId) {
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const available = Boolean(modules?.governor);
  const prepare = useCallback(
    (call: ModuleCall, summary: string) =>
      persistModuleCallDraft(communityId, {
        targetId,
        functionName: call.functionName,
        args: [...call.args],
        summary: summary.split("\n")[0]
      }),
    [communityId, targetId]
  );
  return { available, href: buildModuleCallProposalHref(communityId) as string, prepare };
}
