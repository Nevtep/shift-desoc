"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { useChainId, usePublicClient } from "wagmi";

import type { TreasuryBalance } from "../lib/economy/treasury";
import { readSafeBalances } from "../lib/treasury/balances";

/** Safe token balances read on chain (SHI-247): independent of the indexer. */
export function useTreasuryBalances(input: { safe?: Address; communityToken?: string; tokens: string[] }) {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { safe, communityToken } = input;
  const tokens = [...new Set(input.tokens.map((t) => t.toLowerCase()))].sort();
  const query = useQuery<TreasuryBalance[]>({
    queryKey: ["treasury-balances", chainId, safe ?? null, communityToken ?? null, tokens],
    queryFn: () =>
      readSafeBalances(publicClient as unknown as Parameters<typeof readSafeBalances>[0], { safe: safe as Address, communityToken, tokens }),
    enabled: Boolean(safe && publicClient),
    staleTime: 10_000,
    retry: false,
  });
  return { data: query.data ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}
