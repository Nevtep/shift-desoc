"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { useChainId, usePublicClient } from "wagmi";

import { createTokenMetaReader, readBackingToken } from "../lib/treasury/token-meta";

type ReadClient = Parameters<typeof readBackingToken>[0];

/** The community payment token (the CommunityToken's backing USDC); decimals are null until read on chain. */
export function usePaymentToken(communityToken: Address | undefined): { decimals: number | null; symbol: string | null } {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const query = useQuery({
    queryKey: ["payment-token", chainId, communityToken ?? null],
    enabled: Boolean(communityToken && publicClient),
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const client = publicClient as unknown as ReadClient;
      const token = await readBackingToken(client, communityToken as Address);
      return token ? await createTokenMetaReader(client)(token) : null;
    },
  });
  return { decimals: query.data?.decimals ?? null, symbol: query.data?.symbol ?? null };
}
