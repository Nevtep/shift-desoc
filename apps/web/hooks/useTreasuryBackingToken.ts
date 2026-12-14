"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { usePublicClient } from "wagmi";

import { readBackingToken } from "../lib/treasury/token-meta";

/** `CommunityToken.USDC()`, the off-ramp's default token. `null` while loading or when the read failed. */
export function useTreasuryBackingToken(communityToken?: Address): Address | null {
  const client = usePublicClient();
  const query = useQuery<Address | null>({
    queryKey: ["treasury-backing-token", communityToken ?? null],
    queryFn: () => readBackingToken(client as never, communityToken as Address),
    enabled: Boolean(client && communityToken),
    staleTime: 60_000,
    retry: false,
  });
  return query.data ?? null;
}
