"use client";

import { useMemo } from "react";

import { useApiQuery } from "./useApiQuery";
import { normalizeTreasurySummary, type TreasurySummary } from "../lib/economy/treasury";

/**
 * `GET /communities/:id/treasury` (SHI-247 S5). `data` is null while loading and on any failure: callers show
 * "unavailable", never a fabricated empty treasury.
 */
export function useTreasury(communityId: number) {
  const query = useApiQuery<unknown>(["treasury", communityId], `/communities/${communityId}/treasury`, {
    staleTime: 10_000,
    retry: false,
    enabled: Number.isFinite(communityId) && communityId > 0,
  });
  const data: TreasurySummary | null = useMemo(() => normalizeTreasurySummary(query.data), [query.data]);
  return { data, isLoading: query.isLoading, isError: query.isError || (query.isSuccess && data === null), refetch: query.refetch };
}
