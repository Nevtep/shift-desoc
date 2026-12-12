"use client";

import { useApiQuery } from "./useApiQuery";
import type { InvestmentDto } from "../lib/economy/investments";

export function useInvestments(communityId: number, investor?: string) {
  const qs = investor ? `?investor=${investor.toLowerCase()}` : "";
  const query = useApiQuery<{ items: InvestmentDto[] }>(
    ["investments", communityId, investor ?? "all"],
    `/communities/${communityId}/investments${qs}`,
    { staleTime: 10_000, retry: false, enabled: Number.isFinite(communityId) && communityId > 0 }
  );
  return { items: query.data?.items ?? [], isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}
