"use client";

import { useMemo } from "react";

import { useApiQuery } from "./useApiQuery";
import { normalizeActivity, type TreasuryActivity } from "../lib/economy/treasury";

/** `GET /communities/:id/treasury/activity`: merged feed, offset/limit pagination (`nextOffset`). */
export function useTreasuryActivity(communityId: number, offset = 0) {
  const path = `/communities/${communityId}/treasury/activity${offset > 0 ? `?offset=${offset}` : ""}`;
  const query = useApiQuery<unknown>(["treasury-activity", communityId, offset], path, {
    staleTime: 10_000,
    retry: false,
    enabled: Number.isFinite(communityId) && communityId > 0,
  });
  const data: TreasuryActivity | null = useMemo(() => normalizeActivity(query.data), [query.data]);
  return { data, isLoading: query.isLoading, isError: query.isError || (query.isSuccess && data === null), refetch: query.refetch };
}
