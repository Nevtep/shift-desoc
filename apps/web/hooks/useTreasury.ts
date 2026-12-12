"use client";

import { useApiQuery } from "./useApiQuery";
import type { TreasuryDto } from "../lib/economy/treasury";

export function useTreasury(communityId: number) {
  const query = useApiQuery<TreasuryDto>(["treasury", communityId], `/communities/${communityId}/treasury`, {
    staleTime: 10_000,
    retry: false,
    enabled: Number.isFinite(communityId) && communityId > 0,
  });
  return { data: query.data ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}
