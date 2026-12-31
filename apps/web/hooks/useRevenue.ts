"use client";

import { useApiQuery } from "./useApiQuery";
import type { RevenueDto } from "../lib/economy/revenue";

export function useRevenue(communityId: number) {
  const query = useApiQuery<RevenueDto>(["revenue", communityId], `/communities/${communityId}/revenue`, {
    staleTime: 10_000,
    retry: false,
    enabled: Number.isFinite(communityId) && communityId > 0,
  });
  return { data: query.data ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}
