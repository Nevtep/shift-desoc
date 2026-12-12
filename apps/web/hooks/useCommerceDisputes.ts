"use client";

import { useApiQuery } from "./useApiQuery";
import type { DisputesResponse } from "../lib/commerce/disputes";

export function useCommerceDisputes(communityId: number) {
  const q = useApiQuery<DisputesResponse>(["commerce-disputes", communityId], `/communities/${communityId}/disputes`, {
    staleTime: 10_000,
    retry: false,
    enabled: communityId > 0,
  });
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}
