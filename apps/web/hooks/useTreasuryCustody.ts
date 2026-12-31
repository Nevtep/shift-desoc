"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { usePublicClient } from "wagmi";

import { readCustody, type CustodyFacts, type CustodyReadClient } from "../lib/treasury/custody";

/** Custody facts read ON CHAIN (SHI-247 S7): the page never depends only on the indexer. */
export function useTreasuryCustody(input: { safe?: Address; adapter?: Address }) {
  const publicClient = usePublicClient();
  const { safe, adapter } = input;
  const query = useQuery<CustodyFacts>({
    queryKey: ["treasury-custody", safe ?? null, adapter ?? null],
    queryFn: () => readCustody(publicClient as unknown as CustodyReadClient, { safe: safe as Address, adapter: adapter as Address }),
    enabled: Boolean(safe && adapter && publicClient),
    staleTime: 10_000,
    retry: false,
  });
  return { data: query.data ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}
