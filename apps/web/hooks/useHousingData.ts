"use client";

import { useApiQuery } from "./useApiQuery";
import type { HousingResponse } from "../lib/commerce/housing";

export function useHousingData(communityId: number, guest?: string) {
  const suffix = guest ? `?guest=${guest.toLowerCase()}` : "";
  const q = useApiQuery<HousingResponse>(["housing", communityId, guest ?? ""], `/communities/${communityId}/housing${suffix}`, {
    staleTime: 10_000,
    retry: false,
    enabled: communityId > 0,
  });
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}
