"use client";

import { useMemo } from "react";

import { useApiQuery } from "./useApiQuery";
import { normalizePolicy, type TreasuryPolicy } from "../lib/economy/treasury";

/** `GET /communities/:id/treasury/policy` (SHI-247 S5). */
export function useTreasuryPolicy(communityId: number) {
  const query = useApiQuery<unknown>(["treasury-policy", communityId], `/communities/${communityId}/treasury/policy`, {
    staleTime: 10_000,
    retry: false,
    enabled: Number.isFinite(communityId) && communityId > 0,
  });
  const data: TreasuryPolicy | null = useMemo(() => normalizePolicy(query.data), [query.data]);
  return { data, isLoading: query.isLoading, isError: query.isError || (query.isSuccess && data === null), refetch: query.refetch };
}
