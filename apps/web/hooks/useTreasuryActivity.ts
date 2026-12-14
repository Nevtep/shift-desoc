"use client";

import { useMemo } from "react";

import { useApiQuery } from "./useApiQuery";
import { normalizeActivity, type TreasuryActivity } from "../lib/economy/treasury";

/** `GET /communities/:id/treasury/activity` (SHI-247 S5): first page only; pagination via `nextCursor`. */
export function useTreasuryActivity(communityId: number, cursor?: string | null) {
  const path = `/communities/${communityId}/treasury/activity${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`;
  const query = useApiQuery<unknown>(["treasury-activity", communityId, cursor ?? null], path, {
    staleTime: 10_000,
    retry: false,
    enabled: Number.isFinite(communityId) && communityId > 0,
  });
  const data: TreasuryActivity | null = useMemo(() => normalizeActivity(query.data), [query.data]);
  return { data, isLoading: query.isLoading, isError: query.isError || (query.isSuccess && data === null), refetch: query.refetch };
}
