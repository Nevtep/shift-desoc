"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { useChainId, usePublicClient } from "wagmi";

import { createTokenMetaReader, readStoreToken } from "../lib/treasury/token-meta";

type ReadClient = Parameters<typeof readStoreToken>[0];

/** The community payment token (the stablecoin the Marketplace sells in); decimals are null until read on chain. */
export function usePaymentToken(marketplace: Address | undefined): { decimals: number | null; symbol: string | null } {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const query = useQuery({
    queryKey: ["payment-token", chainId, marketplace ?? null],
    enabled: Boolean(marketplace && publicClient),
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const client = publicClient as unknown as ReadClient;
      const token = await readStoreToken(client, marketplace as Address);
      return token ? await createTokenMetaReader(client)(token) : null;
    },
  });
  return { decimals: query.data?.decimals ?? null, symbol: query.data?.symbol ?? null };
}
