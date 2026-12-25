"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount, useChainId, usePublicClient } from "wagmi";
import type { Abi, Address } from "viem";

import { useWriteContract } from "./useWriteContract";
import { getContractConfig } from "../lib/contracts";
import { getTargetAbi, type ActionTargetId } from "../lib/actions/registry";
import { resolveTargetAddress } from "../lib/actions/target-resolution";
import { readTargetFunctionRole, type CanCallReader } from "../lib/admin/can-call";
import { buildModuleCallProposalHref, persistModuleCallDraft, resolveFunctionSelector } from "../lib/admin/module-call";
import {
  decideWriteSurface,
  isUserRejection,
  WriteFailedError,
  WriteRejectedError,
  writeFailureReason,
  type CanCallStatus,
  type RegistryTimelockGate,
  type WriteSurface,
} from "../lib/admin/write-surface";
import { getWriteSurfaceI18n } from "../lib/i18n-write-surface";
import { useCommunityModules } from "./useCommunityModules";
import { useCommunityAdminAuthority, useModuleCallAuthority } from "./useModuleCallAuthority";
import { modulesReadForWrites } from "../lib/community-module-read";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export type UseWriteSurfaceInput = {
  communityId: number;
  /** Governance proposal target; also resolves the module address when `target` is not given. */
  targetId?: ActionTargetId;
  /** Explicit module address (wins over the one resolved from `targetId`). */
  target?: string;
  /** Explicit AccessManager address (defaults to the community's). */
  accessManager?: string;
  abi?: Abi;
  functionName: string;
  /** The function is not `restricted` on-chain (e.g. holder claims): always direct for a connected wallet. */
  unrestricted?: boolean;
  /** CommunityRegistry/ParamController writer: once a registry timelock exists only it may write (R-02). */
  timelockGated?: boolean;
  /** The SBT the caller acts with on an `sbtPermitted` function (0 or absent: AccessManager only). */
  callerTokenId?: bigint;
  /**
   * Who authorizes the call on-chain. `accessManager` (default): AccessManager `canCall`. `communityAdmin`:
   * CommunityRegistry `communityAdmins(communityId, caller)` (`grantCommunityRole`/`revokeCommunityRole`).
   */
  authority?: "accessManager" | "communityAdmin";
  enabled?: boolean;
};

/** Where a direct write is: simulating, the wallet is asking for a signature, or the tx was sent and is being mined. */
export type WritePhase = "simulating" | "awaiting_signature" | "confirming";

export type WriteSurfaceExecution = { txHash: `0x${string}`; receipt?: unknown };

/**
 * The one decision behind every Manager write (SHI-301): direct call, governance proposal or disabled with a
 * reason, derived from the contracts (AccessManager `canCall` for the wallet and for the timelock, the
 * registry timelock) and never from a mode switch. `execute` always simulates before it sends.
 */
export function useWriteSurface(input: UseWriteSurfaceInput) {
  const { communityId, targetId, functionName, unrestricted = false, timelockGated = false, enabled = true, authority = "accessManager", callerTokenId } = input;
  const positionNamed = callerTokenId !== undefined && callerTokenId > 0n;
  const abi = useMemo(() => input.abi ?? (targetId ? getTargetAbi(targetId) : undefined), [input.abi, targetId]);
  const chainId = useChainId();
  const account = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const modulesQuery = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesQuery;
  const modulesRead = modulesReadForWrites(modulesQuery);
  const retryModules = useCallback(() => modulesQuery.refetch?.(), [modulesQuery.refetch]);
  const clientRef = useRef(publicClient);
  clientRef.current = publicClient;

  const target = useMemo<string | undefined>(() => {
    if (input.target) return input.target;
    if (!targetId) return undefined;
    try {
      return resolveTargetAddress(targetId, chainId, modules ?? {}) ?? undefined;
    } catch {
      return undefined;
    }
  }, [input.target, targetId, chainId, modules]);
  const accessManager = input.accessManager ?? modules?.accessManager;
  const governor = modules?.governor;
  const timelock = modules?.timelock;
  const connected = account.status === "connected" && Boolean(account.address);
  const selector = useMemo(() => (abi ? resolveFunctionSelector(abi, functionName) : null), [abi, functionName]);
  const checkEnabled = enabled && connected && Boolean(target) && Boolean(abi) && !unrestricted;

  const viaAccessManager = authority === "accessManager";
  const registryConfig = useMemo(() => {
    if (viaAccessManager) return null;
    try {
      return getContractConfig("communityRegistry", chainId);
    } catch {
      return null;
    }
  }, [viaAccessManager, chainId]);

  const accessWallet = useModuleCallAuthority({
    walletAddress: account.address,
    target,
    accessManager,
    abi: abi ?? [],
    functionName,
    publicClient: publicClient as CanCallReader | null | undefined,
    enabled: checkEnabled && viaAccessManager,
  });
  const accessExecutor = useModuleCallAuthority({
    walletAddress: timelock,
    target,
    accessManager,
    abi: abi ?? [],
    functionName,
    publicClient: publicClient as CanCallReader | null | undefined,
    enabled: checkEnabled && viaAccessManager && Boolean(governor),
  });
  const adminWallet = useCommunityAdminAuthority({
    communityId,
    walletAddress: account.address,
    registry: registryConfig?.address,
    abi: registryConfig?.abi,
    publicClient: publicClient as CanCallReader | null | undefined,
    enabled: checkEnabled && !viaAccessManager,
  });
  const adminExecutor = useCommunityAdminAuthority({
    communityId,
    walletAddress: timelock,
    registry: registryConfig?.address,
    abi: registryConfig?.abi,
    publicClient: publicClient as CanCallReader | null | undefined,
    enabled: checkEnabled && !viaAccessManager && Boolean(governor),
  });
  const wallet = viaAccessManager ? accessWallet : adminWallet;
  const executor = viaAccessManager ? accessExecutor : adminExecutor;
  const walletCanCall: CanCallStatus = unrestricted ? "verified" : wallet.hasDirectWrite ? "verified" : wallet.status;
  const executorCanCall: CanCallStatus = executor.hasDirectWrite ? "verified" : executor.status;

  // Role guarding the selector, only read when the wallet is plainly unauthorized (row 7 wording).
  const [role, setRole] = useState<{ key: string; id: number | null } | null>(null);
  const roleKey = `${accessManager}:${target}:${selector}`;
  useEffect(() => {
    if (walletCanCall !== "unauthorized" || !viaAccessManager) return;
    let cancelled = false;
    void readTargetFunctionRole({ client: clientRef.current as CanCallReader | null, accessManager, target, selector }).then(
      (id) => !cancelled && setRole({ key: roleKey, id })
    );
    return () => {
      cancelled = true;
    };
  }, [walletCanCall, viaAccessManager, roleKey, accessManager, target, selector]);
  const roleId = role?.key === roleKey ? role.id ?? undefined : undefined;

  // CommunityRegistry.getTimelock(communityId): the same read ParamController/CommunityRegistry gate on.
  const [gateState, setGateState] = useState<{ key: string; gate: RegistryTimelockGate } | null>(null);
  const gateKey = `${chainId}:${communityId}`;
  useEffect(() => {
    if (!timelockGated || !enabled) return;
    let cancelled = false;
    void (async () => {
      let gate: RegistryTimelockGate = "unavailable";
      try {
        const registry = getContractConfig("communityRegistry", chainId);
        const client = clientRef.current as CanCallReader | null | undefined;
        if (client) {
          const timelockAddress = await client.readContract({
            address: registry.address,
            abi: registry.abi,
            functionName: "getTimelock",
            args: [BigInt(communityId)],
          });
          const value = typeof timelockAddress === "string" ? timelockAddress.toLowerCase() : "";
          gate = !value ? "unavailable" : value === ZERO_ADDRESS ? "none" : "timelock-required";
        }
      } catch {
        gate = "unavailable";
      }
      if (!cancelled) setGateState({ key: gateKey, gate });
    })();
    return () => {
      cancelled = true;
    };
  }, [timelockGated, enabled, chainId, communityId, gateKey]);
  const registryTimelockGate: RegistryTimelockGate = !timelockGated
    ? "none"
    : gateState?.key === gateKey
      ? gateState.gate
      : "unknown";

  const surface: WriteSurface = useMemo(
    () =>
      decideWriteSurface({
        walletConnected: connected,
        moduleResolved: Boolean(target) && Boolean(abi) && Boolean(selector || unrestricted),
        walletCanCall,
        executorCanCall,
        governorPresent: Boolean(governor),
        registryTimelockGate,
        roleId,
        positionNamed,
        modulesRead,
      }),
    [connected, target, abi, selector, unrestricted, walletCanCall, executorCanCall, governor, registryTimelockGate, roleId, positionNamed, modulesRead]
  );

  const execute = useCallback(
    async (
      args: readonly unknown[],
      options: {
        waitForReceipt?: boolean;
        onPhase?: (phase: WritePhase) => void;
        /** Native value for payable functions. */
        value?: bigint;
        /** View function whose result is the native value to send, read right before the call. */
        valueFrom?: string;
        /** Arguments of `valueFrom`. */
        valueFromArgs?: readonly unknown[];
      } = {}
    ): Promise<WriteSurfaceExecution> => {
      const t = getWriteSurfaceI18n();
      if (surface.kind !== "direct") throw new Error(t.notDirect);
      const client = clientRef.current;
      if (!client || !target || !abi) throw new Error(t.moduleUnavailable);
      let phase: WritePhase = "simulating";
      try {
        options.onPhase?.("simulating");
        // Payable calls send what the contract quotes right now (e.g. `arbitrationCost`).
        const value =
          options.value ??
          (options.valueFrom
            ? ((await client.readContract({ address: target as Address, abi, functionName: options.valueFrom, args: options.valueFromArgs })) as bigint)
            : undefined);
        const request = { address: target as Address, abi, functionName, args, ...(value === undefined ? {} : { value }) };
        const simulation = (await client.simulateContract({ ...request, account: account.address } as never)) as
          | { request?: unknown }
          | undefined;
        phase = "awaiting_signature";
        options.onPhase?.("awaiting_signature");
        const txHash = (await writeContractAsync((simulation?.request ?? request) as never)) as `0x${string}`;
        phase = "confirming";
        options.onPhase?.("confirming");
        const receipt =
          options.waitForReceipt === false || !client.waitForTransactionReceipt
            ? undefined
            : await client.waitForTransactionReceipt({ hash: txHash });
        // A mined-but-reverted transaction resolves the wait: report it as a failure, never as success.
        if ((receipt as { status?: string } | undefined)?.status === "reverted") throw new Error(t.reverted);
        return { txHash, receipt };
      } catch (error) {
        // Only the signing step can be declined by the user; that is not a failure.
        if (phase === "awaiting_signature" && isUserRejection(error)) throw new WriteRejectedError(t.signatureRejected, { cause: error });
        throw new WriteFailedError(writeFailureReason(error), { cause: error });
      }
    },
    [surface.kind, target, abi, functionName, account.address, writeContractAsync]
  );

  const prepareProposal = useCallback(
    (args: readonly unknown[], summary: string): boolean => {
      if (surface.kind !== "proposal" || !targetId) return false;
      return persistModuleCallDraft(communityId, {
        targetId,
        ...(target ? { target } : {}),
        functionName,
        args: [...args],
        summary: summary.split("\n")[0],
      });
    },
    [surface.kind, targetId, target, communityId, functionName]
  );

  return {
    surface,
    isChecking: surface.kind === "disabled" && surface.reason === "checking",
    target,
    chainId,
    functionName,
    hasProposalTarget: Boolean(targetId),
    proposalHref: buildModuleCallProposalHref(communityId) as string,
    execute,
    prepareProposal,
    /** Reads the community modules again (shown with the `modules_unreadable` reason). */
    retryModules,
  };
}

export type WriteSurfaceController = ReturnType<typeof useWriteSurface>;
