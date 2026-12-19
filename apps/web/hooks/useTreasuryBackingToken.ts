"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { usePublicClient } from "wagmi";

import { readStoreToken } from "../lib/treasury/token-meta";

/** `Marketplace.usdc()`, the off-ramp's default token. `null` while loading or when the read failed. */
export function useTreasuryBackingToken(marketplace?: Address): Address | null {
  const client = usePublicClient();
  const query = useQuery<Address | null>({
    queryKey: ["treasury-backing-token", marketplace ?? null],
    queryFn: () => readStoreToken(client as never, marketplace as Address),
    enabled: Boolean(client && marketplace),
    staleTime: 60_000,
    retry: false,
  });
  return query.data ?? null;
}
