"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { erc20Abi, parseEventLogs, type Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useSwitchChain } from "wagmi";

import cohortRegistryArtifact from "../abis/CohortRegistry.json" assert { type: "json" };
import investmentCohortManagerArtifact from "../abis/InvestmentCohortManager.json" assert { type: "json" };
import { useApiQuery } from "./useApiQuery";
import { useCommunityModules } from "./useCommunityModules";
import { useWriteSurface, type WritePhase } from "./useWriteSurface";
import { isUserRejection } from "../lib/admin/write-surface";
import { onchainDecimals } from "../lib/economy/community-token";
import type { CohortOpenState, InvestmentDto } from "../lib/economy/investments";

export function useInvestments(communityId: number, investor?: string) {
  const qs = investor ? `?investor=${investor.toLowerCase()}` : "";
  const query = useApiQuery<{ items: InvestmentDto[] }>(
    ["investments", communityId, investor ?? "all"],
    `/communities/${communityId}/investments${qs}`,
    { staleTime: 10_000, retry: false, enabled: Number.isFinite(communityId) && communityId > 0 }
  );
  return { items: query.data?.items ?? [], isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}

const ICM_ABI = investmentCohortManagerArtifact.abi as Abi;
const REGISTRY_ABI = cohortRegistryArtifact.abi as Abi;

export type InvestStatus =
  | { kind: "idle" }
  | { kind: "approving" }
  | { kind: "simulating" }
  | { kind: "awaiting_signature" }
  | { kind: "sending" }
  | { kind: "done" }
  /** `rejected`: the user declined the wallet signature (not a failure). */
  | { kind: "error"; rejected?: boolean };

const PHASE_STATUS: Record<WritePhase, InvestStatus> = {
  simulating: { kind: "simulating" },
  awaiting_signature: { kind: "awaiting_signature" },
  confirming: { kind: "sending" },
};

type InvestReads = {
  decimals: number | null;
  token: `0x${string}`;
  balance: bigint;
  allowance: bigint;
  paused: boolean;
  cohort: CohortOpenState;
  termsHash: `0x${string}`;
};

/**
 * Investor deposit into one cohort (SHI-289 as shipped: `InvestmentCohortManager.invest(cohortId, amount,
 * acceptedTermsHash, metadata)`): the USDC goes straight to the community Safe and the SBT weight equals the
 * amount. Reads on-chain state, simulates before sending and parses the weight from the receipt.
 */
export function useInvestCohort(communityId: number, cohortId: number | null) {
  const chainId = useChainId();
  const { address, chainId: walletChainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const client = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const icm = modules?.investmentCohortManager as `0x${string}` | undefined;
  const registry = modules?.cohortRegistry as `0x${string}` | undefined;
  const [reads, setReads] = useState<InvestReads | null>(null);
  const [readError, setReadError] = useState(false);
  const [status, setStatus] = useState<InvestStatus>({ kind: "idle" });
  // Every direct write goes through the one write surface: simulate first, then the signature phase, then confirmation.
  const investWriter = useWriteSurface({ communityId, target: icm, abi: ICM_ABI, functionName: "invest", unrestricted: true });
  const approveWriter = useWriteSurface({ communityId, target: reads?.token, abi: erc20Abi as Abi, functionName: "approve", unrestricted: true });
  const [received, setReceived] = useState<bigint | null>(null);
  const [tick, setTick] = useState(0);
  // Synchronous guard against a double click sending two transactions before React re-renders.
  const inFlight = useRef(false);

  // A different cohort starts clean: no stale reads, status or received weight from the previous one.
  useEffect(() => {
    setReads(null);
    setReadError(false);
    setStatus({ kind: "idle" });
    setReceived(null);
  }, [cohortId]);

  /** The wallet must be on the configured chain before any write; asks it to switch, or fails with the wallet's own error. */
  const ensureChain = useCallback(async () => {
    if (walletChainId !== undefined && walletChainId !== chainId) await switchChainAsync({ chainId });
  }, [walletChainId, chainId, switchChainAsync]);

  useEffect(() => {
    let cancelled = false;
    if (!icm || !registry || !client || cohortId === null) {
      setReads(null);
      return;
    }
    const read = (to: `0x${string}`, abi: Abi, functionName: string, args: unknown[] = []) => client.readContract({ address: to, abi, functionName, args } as never);
    (async () => {
      const [token, paused, plan, cohort] = await Promise.all([
        read(icm, ICM_ABI, "investmentToken"),
        read(icm, ICM_ABI, "paused"),
        read(icm, ICM_ABI, "cohortPlan", [BigInt(cohortId)]),
        read(registry, REGISTRY_ABI, "getCohort", [BigInt(cohortId)]),
      ]);
      const tokenAddress = token as `0x${string}`;
      const [decimals, balance, allowance] = address
        ? await Promise.all([
            read(tokenAddress, erc20Abi as Abi, "decimals"),
            read(tokenAddress, erc20Abi as Abi, "balanceOf", [address]),
            read(tokenAddress, erc20Abi as Abi, "allowance", [address, icm]),
          ])
        : [await read(tokenAddress, erc20Abi as Abi, "decimals"), 0n, 0n];
      const c = cohort as { active: boolean; endAt: bigint; termsHash: `0x${string}` };
      if (cancelled) return;
      setReadError(false);
      setReads({
        decimals: onchainDecimals(decimals),
        token: tokenAddress,
        balance: balance as bigint,
        allowance: allowance as bigint,
        paused: Boolean(paused),
        cohort: { active: Boolean(c.active), expired: c.endAt !== 0n && BigInt(Math.floor(Date.now() / 1000)) > c.endAt, staged: (plan as bigint) !== 0n },
        termsHash: c.termsHash,
      });
    })().catch(() => {
      if (!cancelled) {
        setReads(null);
        setReadError(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [icm, registry, client, cohortId, address, tick]);

  const approve = useCallback(
    async (amount: bigint) => {
      if (!reads || !icm || inFlight.current) return;
      inFlight.current = true;
      setStatus({ kind: "approving" });
      try {
        await ensureChain();
        await approveWriter.execute([icm, amount], {
          onPhase: (phase) => setStatus(phase === "confirming" ? { kind: "approving" } : PHASE_STATUS[phase]),
        });
        setStatus({ kind: "idle" });
        setTick((n) => n + 1);
      } catch (error) {
        setStatus(isUserRejection(error) ? { kind: "error", rejected: true } : { kind: "error" });
      } finally {
        inFlight.current = false;
      }
    },
    [reads, icm, approveWriter.execute, ensureChain]
  );

  const invest = useCallback(
    async (amount: bigint) => {
      if (!reads || !icm || !address || cohortId === null || inFlight.current) return;
      inFlight.current = true;
      try {
        await ensureChain();
        const { receipt: mined } = await investWriter.execute([BigInt(cohortId), amount, reads.termsHash, "0x"], {
          onPhase: (phase) => setStatus(PHASE_STATUS[phase]),
        });
        const receipt = mined as { status?: string; logs: Parameters<typeof parseEventLogs>[0]["logs"] } | undefined;
        if (receipt && receipt.status !== "success") throw new Error("Investment transaction reverted");
        const issued = receipt ? parseEventLogs({ abi: ICM_ABI, eventName: "InvestmentIssued", logs: receipt.logs }) : [];
        const weight = (issued[0] as { args?: { weight?: bigint } } | undefined)?.args?.weight;
        setReceived(weight ?? null);
        setStatus({ kind: "done" });
        setTick((n) => n + 1);
      } catch (error) {
        setStatus(isUserRejection(error) ? { kind: "error", rejected: true } : { kind: "error" });
      } finally {
        inFlight.current = false;
      }
    },
    [reads, icm, address, cohortId, investWriter.execute, ensureChain]
  );

  return {
    ready: reads !== null,
    readError,
    moduleReady: Boolean(icm && registry),
    decimals: reads?.decimals ?? null,
    balance: reads?.balance ?? null,
    allowance: reads?.allowance ?? null,
    cohort: reads?.cohort ?? null,
    paused: reads?.paused ?? false,
    status,
    received,
    approve,
    invest,
  };
}

/** Decimals of the investment token (USDC), read on-chain; null until read or when unreadable. */
export function useInvestmentTokenDecimals(communityId: number): number | null {
  const chainId = useChainId();
  const client = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const icm = modules?.investmentCohortManager as `0x${string}` | undefined;
  const [decimals, setDecimals] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!icm || !client) {
      setDecimals(null);
      return;
    }
    (async () => {
      const token = (await client.readContract({ address: icm, abi: ICM_ABI, functionName: "investmentToken" } as never)) as `0x${string}`;
      const d = await client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
      if (!cancelled) setDecimals(onchainDecimals(d));
    })().catch(() => !cancelled && setDecimals(null));
    return () => {
      cancelled = true;
    };
  }, [icm, client]);
  return decimals;
}
