"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { erc20Abi, type Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useSwitchChain } from "wagmi";

import cohortRegistryArtifact from "../abis/CohortRegistry.json" assert { type: "json" };
import investmentCohortManagerArtifact from "../abis/InvestmentCohortManager.json" assert { type: "json" };
import { useApiQuery } from "./useApiQuery";
import { useCommunityModules } from "./useCommunityModules";
import { useWriteSurface, type WritePhase } from "./useWriteSurface";
import { isUserRejection } from "../lib/admin/write-surface";
import { onchainDecimals } from "../lib/economy/amounts";
import type { InvestmentDto, RoundOpenState } from "../lib/economy/investments";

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
/** CohortRegistry.Status: NONE 0, OPEN 1, COLLECTING 2, ENDED 3, FAILED 4. */
const COHORT_STATUS_OPEN = 1;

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
  /** The InvestmentCohortManager that created the round (`getCohort(id).manager`): it runs the round to the end. */
  manager: `0x${string}`;
  decimals: number | null;
  token: `0x${string}`;
  balance: bigint;
  allowance: bigint;
  paused: boolean;
  round: RoundOpenState;
  termsHash: `0x${string}`;
};

/**
 * Investing in one round (SHI-333: `InvestmentCohortManager.invest(cohortId, amount, acceptedTermsHash, metadata)`):
 * the USDC stays in the round's escrow until the round closes and the investment SBT is minted now. Reads on-chain
 * state and simulates before sending. Every read, the allowance and the writes target the manager recorded on the
 * cohort: a replaced manager keeps running the rounds it created.
 */
export function useInvestRound(communityId: number, cohortId: number | null) {
  const chainId = useChainId();
  const { address, chainId: walletChainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const client = usePublicClient();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesRead;
  const registry = modules?.cohortRegistry as `0x${string}` | undefined;
  const [reads, setReads] = useState<InvestReads | null>(null);
  const [readError, setReadError] = useState(false);
  const [status, setStatus] = useState<InvestStatus>({ kind: "idle" });
  // Every direct write goes through the one write surface: simulate first, then the signature phase, then confirmation.
  const investWriter = useWriteSurface({ communityId, target: reads?.manager, abi: ICM_ABI, functionName: "invest", unrestricted: true });
  const approveWriter = useWriteSurface({ communityId, target: reads?.token, abi: erc20Abi as Abi, functionName: "approve", unrestricted: true });
  const [tick, setTick] = useState(0);
  // Synchronous guard against a double click sending two transactions before React re-renders.
  const inFlight = useRef(false);

  // A different round starts clean: no stale reads or status from the previous one.
  useEffect(() => {
    setReads(null);
    setReadError(false);
    setStatus({ kind: "idle" });
  }, [cohortId]);

  /** The wallet must be on the configured chain before any write; asks it to switch, or fails with the wallet's own error. */
  const ensureChain = useCallback(async () => {
    if (walletChainId !== undefined && walletChainId !== chainId) await switchChainAsync({ chainId });
  }, [walletChainId, chainId, switchChainAsync]);

  useEffect(() => {
    let cancelled = false;
    if (!registry || !client || cohortId === null) {
      setReads(null);
      return;
    }
    const read = (to: `0x${string}`, abi: Abi, functionName: string, args: unknown[] = []) => client.readContract({ address: to, abi, functionName, args } as never);
    (async () => {
      // CohortRegistry.Status: NONE 0, OPEN 1, COLLECTING 2, ENDED 3, FAILED 4.
      const c = (await read(registry, REGISTRY_ABI, "getCohort", [BigInt(cohortId)])) as {
        status: number;
        raised: bigint;
        targetAmount: bigint;
        termsHash: `0x${string}`;
        manager: `0x${string}`;
      };
      if (!c.manager || /^0x0{40}$/i.test(c.manager)) throw new Error("Round has no manager");
      const manager = c.manager;
      const [token, paused, round] = await Promise.all([
        read(manager, ICM_ABI, "investmentToken"),
        read(manager, ICM_ABI, "paused"),
        read(manager, ICM_ABI, "getRound", [BigInt(cohortId)]),
      ]);
      const tokenAddress = token as `0x${string}`;
      const [decimals, balance, allowance] = address
        ? await Promise.all([
            read(tokenAddress, erc20Abi as Abi, "decimals"),
            read(tokenAddress, erc20Abi as Abi, "balanceOf", [address]),
            read(tokenAddress, erc20Abi as Abi, "allowance", [address, manager]),
          ])
        : [await read(tokenAddress, erc20Abi as Abi, "decimals"), 0n, 0n];
      // getRound returns (terms, arbitrator, released, refundOpen, releasedTotal, withdrawnTotal).
      const deadline = (round as readonly [{ deadline: bigint }])[0].deadline;
      const now = BigInt(Math.floor(Date.now() / 1000));
      if (cancelled) return;
      setReadError(false);
      setReads({
        manager,
        decimals: onchainDecimals(decimals),
        token: tokenAddress,
        balance: balance as bigint,
        allowance: allowance as bigint,
        paused: Boolean(paused),
        round: { open: Number(c.status) === COHORT_STATUS_OPEN && now <= deadline, remaining: c.targetAmount > c.raised ? c.targetAmount - c.raised : 0n },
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
  }, [registry, client, cohortId, address, tick]);

  const approve = useCallback(
    async (amount: bigint) => {
      if (!reads || inFlight.current) return;
      inFlight.current = true;
      setStatus({ kind: "approving" });
      try {
        await ensureChain();
        await approveWriter.execute([reads.manager, amount], {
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
    [reads, approveWriter.execute, ensureChain]
  );

  const invest = useCallback(
    async (amount: bigint) => {
      if (!reads || !address || cohortId === null || inFlight.current) return;
      inFlight.current = true;
      try {
        await ensureChain();
        const { receipt: mined } = await investWriter.execute([BigInt(cohortId), amount, reads.termsHash, "0x"], {
          onPhase: (phase) => setStatus(PHASE_STATUS[phase]),
        });
        const receipt = mined as { status?: string } | undefined;
        if (receipt && receipt.status !== "success") throw new Error("Investment transaction reverted");
        setStatus({ kind: "done" });
        setTick((n) => n + 1);
      } catch (error) {
        setStatus(isUserRejection(error) ? { kind: "error", rejected: true } : { kind: "error" });
      } finally {
        inFlight.current = false;
      }
    },
    [reads, address, cohortId, investWriter.execute, ensureChain]
  );

  return {
    ready: reads !== null,
    readError,
    moduleReady: Boolean(registry),
    /** The read of the community modules: tells a failed read apart from a missing module (SHI-358). */
    modulesRead,
    decimals: reads?.decimals ?? null,
    balance: reads?.balance ?? null,
    allowance: reads?.allowance ?? null,
    round: reads?.round ?? null,
    paused: reads?.paused ?? false,
    status,
    approve,
    invest,
  };
}

/**
 * Decimals of the investment token (USDC), read on-chain; null until read or when unreadable. `manager` reads from the
 * manager that created a round; without it, from the community's current manager.
 */
export function useInvestmentTokenDecimals(communityId: number, manager?: string | null): number | null {
  const chainId = useChainId();
  const client = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const icm = (manager || modules?.investmentCohortManager) as `0x${string}` | undefined;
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
