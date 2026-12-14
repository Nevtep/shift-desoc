"use client";

import { useCallback, useEffect, useState } from "react";
import { erc20Abi, type Abi } from "viem";
import { useChainId, usePublicClient } from "wagmi";

import communityTokenArtifact from "../abis/CommunityToken.json" assert { type: "json" };
import investmentCohortManagerArtifact from "../abis/InvestmentCohortManager.json" assert { type: "json" };
import { useCommunityModules } from "./useCommunityModules";
import { useRevenue } from "./useRevenue";
import { onchainDecimals } from "../lib/economy/community-token";
import { accrualsFromRevenue, sumEscrows, type Accruals } from "../lib/economy/integrity";

const TOKEN_ABI = communityTokenArtifact.abi as Abi;
const ICM_ABI = investmentCohortManagerArtifact.abi as Abi;
const MAX_PLANS = 25;

export type ReserveIntegrity = {
  loading: boolean;
  decimals: number | null;
  symbol: string;
  /** USDC held by the token contract. */
  reserve: bigint | null;
  totalSupply: bigint | null;
  /** USDC held by the community Safe (`treasuryVault`). */
  safeBalance: bigint | null;
  /** Staged-release escrows; null when unreadable. */
  escrow: { plans: number; total: bigint } | null;
  accruals: Accruals;
  refetch: () => void;
};

type Chain = Pick<ReserveIntegrity, "decimals" | "symbol" | "reserve" | "totalSupply" | "safeBalance" | "escrow">;

const empty: Chain = { decimals: null, symbol: "", reserve: null, totalSupply: null, safeBalance: null, escrow: null };

/**
 * Chain reads for reserve/supply/Safe/escrows (each one independent: a failed read is null, never zero) and
 * the router accruals from the indexer revenue endpoint (down => unavailable).
 */
export function useReserveIntegrity(communityId: number): ReserveIntegrity {
  const chainId = useChainId();
  const client = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const token = modules?.communityToken as `0x${string}` | undefined;
  const safe = modules?.treasuryVault as `0x${string}` | undefined;
  const icm = modules?.investmentCohortManager as `0x${string}` | undefined;
  const revenue = useRevenue(communityId);
  const [chain, setChain] = useState<Chain>(empty);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (!token || !client) {
      setChain(empty);
      setLoading(false);
      return;
    }
    setLoading(true);
    const attempt = async <T,>(fn: () => Promise<unknown>): Promise<T | null> => {
      try {
        return (await fn()) as T;
      } catch {
        return null;
      }
    };
    const read = (address: `0x${string}`, abi: Abi, functionName: string, args: unknown[] = []) =>
      client.readContract({ address, abi, functionName, args } as never);
    (async () => {
      const usdc = await attempt<`0x${string}`>(() => read(token, TOKEN_ABI, "USDC"));
      const [decimals, symbol, totalSupply] = await Promise.all([
        attempt<number>(() => read(token, TOKEN_ABI, "decimals")),
        attempt<string>(() => read(token, TOKEN_ABI, "symbol")),
        attempt<bigint>(() => read(token, TOKEN_ABI, "totalSupply")),
      ]);
      const reserve = usdc ? await attempt<bigint>(() => read(usdc, erc20Abi as Abi, "balanceOf", [token])) : null;
      const safeBalance = usdc && safe ? await attempt<bigint>(() => read(usdc, erc20Abi as Abi, "balanceOf", [safe])) : null;
      let escrow: Chain["escrow"] = null;
      if (icm) {
        const next = await attempt<bigint>(() => read(icm, ICM_ABI, "nextPlanId"));
        if (next !== null) {
          const ids = Array.from({ length: Math.min(Math.max(Number(next) - 1, 0), MAX_PLANS) }, (_, i) => BigInt(i + 1));
          const balances = await Promise.all(ids.map((id) => attempt<bigint>(() => read(icm, ICM_ABI, "escrowBalanceOf", [id]))));
          const total = sumEscrows(balances);
          escrow = total === null ? null : { plans: ids.length, total };
        }
      }
      if (!cancelled) {
        setChain({ decimals: decimals === null ? null : onchainDecimals(decimals), symbol: symbol ?? "", reserve, totalSupply, safeBalance, escrow });
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, safe, icm, client, tick]);

  const accruals: Accruals = revenue.isError ? { state: "unavailable" } : accrualsFromRevenue(revenue.data, token);
  const refetch = useCallback(() => {
    setTick((n) => n + 1);
    void revenue.refetch();
  }, [revenue]);

  return { loading: loading || revenue.isLoading, ...chain, accruals, refetch };
}
