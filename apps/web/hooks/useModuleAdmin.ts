"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount, useChainId, usePublicClient } from "wagmi";
import type { Abi, Address } from "viem";

import { useWriteContract } from "./useWriteContract";
import { useCommunityModules, type CommunityModules } from "./useCommunityModules";
import type { ValuableActionDirectAuthorityStatus } from "./useValuableActionAuthorityMode";
import { readCanCall, readTargetFunctionRole, type CanCallReader } from "../lib/admin/can-call";
import { buildModuleCallProposalHref, persistModuleCallDraft, resolveFunctionSelector } from "../lib/admin/module-call";
import { decideWriteSurface, type WriteSurface } from "../lib/admin/write-surface";
import type { ActionTargetId } from "../lib/actions/registry";
import { getWriteSurfaceI18n } from "../lib/i18n-write-surface";
import { scheduleIndexerRefresh } from "../lib/indexer-refresh";
import { moduleMissingText, modulesReadForWrites } from "../lib/community-module-read";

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

/** Status vocabulary the admin panels already render for a function the wallet cannot write directly. */
function toPanelStatus(surface: WriteSurface): ValuableActionDirectAuthorityStatus {
  if (surface.kind === "direct") return "verified";
  if (surface.kind === "proposal") return "unauthorized";
  switch (surface.reason) {
    case "checking":
    case "wallet_disconnected":
      return "unknown";
    case "delayed_grant":
      return "delayed";
    case "needs_role":
    case "needs_function_role":
    case "timelock_without_governor":
      return "unauthorized";
    default:
      return "unavailable";
  }
}

const checking = (fns: readonly string[]) =>
  Object.fromEntries(fns.map((fn) => [fn, { kind: "disabled", reason: "checking" } satisfies WriteSurface])) as Record<string, WriteSurface>;

/**
 * `useWriteSurface` for an admin screen that drives several functions of one module (SHI-301): every function
 * gets the same decision (direct / proposal / disabled) from the same reads. `authority` and `proposal` keep the
 * shape the admin panels already consume, but are derived from the decision, so a wallet that lacks the role in
 * an Admin-managed community is never offered a proposal no timelock can execute (F-01).
 */
export function useModuleAdmin<F extends string>(communityId: number, config: ModuleAdminConfig<F>) {
  const { address: wallet, status: accountStatus } = useAccount();
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const queryClient = useQueryClient();
  const { writeContractAsync } = useWriteContract();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesRead;
  // A failed or running read of the modules is never reported as a missing module (SHI-358)
  const readState = modulesReadForWrites(modulesRead);
  const unresolvedReason =
    readState === "failed" ? "modules_unreadable" : readState === "unavailable" ? "modules_unavailable" : readState === "loading" ? "checking" : "module_unresolved";
  const findModules = modulesRead.refetch;
  /** Reads the community modules again, for a Retry after `modules_unreadable`. */
  const retryModules = useCallback(() => findModules?.(), [findModules]);
  const target = modules?.[config.moduleKey] as Address | undefined;
  const accessManager = modules?.accessManager;
  const governor = modules?.governor;
  const timelock = modules?.timelock;
  const connected = accountStatus === "connected" && Boolean(wallet);
  const [surfaces, setSurfaces] = useState<Record<string, WriteSurface>>(() => checking(config.functions));

  useEffect(() => {
    let cancelled = false;
    if (!connected || !target || !accessManager || !publicClient) {
      const reason = !connected ? "wallet_disconnected" : unresolvedReason;
      setSurfaces(Object.fromEntries(config.functions.map((fn) => [fn, { kind: "disabled", reason } satisfies WriteSurface])));
      return;
    }
    setSurfaces(checking(config.functions));
    const client = publicClient as unknown as CanCallReader;
    void Promise.all(
      config.functions.map(async (fn) => {
        const selector = resolveFunctionSelector(config.abi, fn);
        const [walletCanCall, executorCanCall] = await Promise.all([
          readCanCall({ client, accessManager, who: wallet, target, selector }),
          governor && timelock ? readCanCall({ client, accessManager, who: timelock, target, selector }) : Promise.resolve("unavailable" as const),
        ]);
        const roleId =
          walletCanCall === "unauthorized" ? await readTargetFunctionRole({ client, accessManager, target, selector }) : null;
        const surface = decideWriteSurface({
          walletConnected: true,
          moduleResolved: Boolean(selector),
          walletCanCall,
          executorCanCall,
          governorPresent: Boolean(governor && timelock),
          registryTimelockGate: "none",
          roleId: roleId ?? undefined,
        });
        return [fn, surface] as const;
      })
    ).then((pairs) => {
      if (!cancelled) setSurfaces(Object.fromEntries(pairs));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, wallet, target, accessManager, publicClient, governor, timelock, unresolvedReason]);

  const authority = useMemo(
    () => Object.fromEntries(config.functions.map((fn) => [fn, toPanelStatus(surfaces[fn] ?? { kind: "disabled", reason: "checking" })])) as Record<F, ValuableActionDirectAuthorityStatus>,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [surfaces]
  );

  // A proposal is offered only when the timelock can execute every function that is not directly callable;
  // a function disabled by the contracts keeps the whole panel fail-closed for the non-direct ones.
  const proposalAvailable = useMemo(
    () =>
      Boolean(governor && timelock) &&
      config.functions.every((fn) => surfaces[fn]?.kind === "direct" || surfaces[fn]?.kind === "proposal"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [surfaces, governor, timelock]
  );

  const prepare = useCallback(
    (call: ModuleCall, summary: string) =>
      surfaces[call.functionName]?.kind === "proposal" &&
      persistModuleCallDraft(communityId, {
        targetId: config.targetId,
        functionName: call.functionName,
        args: [...call.args],
        summary: summary.split("\n")[0],
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [surfaces, communityId, config.targetId]
  );

  const execute = useCallback(
    async (call: ModuleCall) => {
      if (surfaces[call.functionName]?.kind !== "direct") throw new Error("This action cannot be executed directly with this wallet.");
      if (!publicClient || !target) throw new Error("This module is not available for this community.");
      const request = { address: target, abi: config.abi, functionName: call.functionName, args: call.args } as never;
      await publicClient.simulateContract({ ...(request as object), account: wallet } as never);
      const txHash = await writeContractAsync(request);
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      // A mined-but-reverted transaction resolves the wait: it is a failure, never "updated on-chain".
      if ((receipt as { status?: string } | undefined)?.status === "reverted") throw new Error(getWriteSurfaceI18n().reverted);
      scheduleIndexerRefresh(queryClient, config.invalidate.map((key) => [key, communityId]));
      return { txHash };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [surfaces, publicClient, target, wallet, writeContractAsync, queryClient, communityId]
  );

  const proposal = useMemo(
    () => ({ available: proposalAvailable, href: buildModuleCallProposalHref(communityId) as string, prepare }),
    [proposalAvailable, communityId, prepare]
  );

  return { surfaces: surfaces as Record<F, WriteSurface>, authority, proposal, execute, chainId, modulesRead, retryModules };
}

/**
 * Simulates, signs and waits for a call that needs no AccessManager role (member applications, voting).
 * Restricted functions go through `useModuleAdmin` / `useWriteSurface`, never through this.
 */
export function useModuleExecutor<F extends string>(communityId: number, config: ModuleAdminConfig<F>) {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { address: account } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesRead;
  // Only the fields the message needs, so `execute` is not rebuilt on every render
  const unread = useMemo(
    () => ({ modules, isError: modulesRead.isError, isUnavailable: modulesRead.isUnavailable }),
    [modules, modulesRead.isError, modulesRead.isUnavailable]
  );
  const queryClient = useQueryClient();
  const target = modules?.[config.moduleKey] as Address | undefined;

  const execute = useCallback(
    async (call: ModuleCall) => {
      if (!publicClient || !target) throw new Error(moduleMissingText(unread, "This module is not available for this community."));
      const request = { address: target, abi: config.abi, functionName: call.functionName, args: call.args } as never;
      await publicClient.simulateContract({ ...(request as object), account } as never);
      const txHash = await writeContractAsync(request);
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if ((receipt as { status?: string } | undefined)?.status === "reverted") throw new Error(getWriteSurfaceI18n().reverted);
      scheduleIndexerRefresh(queryClient, config.invalidate.map((key) => [key, communityId]));
      return { txHash };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [publicClient, target, unread, account, writeContractAsync, queryClient, communityId]
  );

  return useMemo(() => ({ execute, chainId }), [execute, chainId]);
}
