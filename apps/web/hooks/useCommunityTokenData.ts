"use client";

import { useApiQuery } from "./useApiQuery";
import type { TokenDto } from "../lib/economy/community-token";

export function useCommunityTokenData(communityId: number) {
  const query = useApiQuery<TokenDto>(["community-token", communityId], `/communities/${communityId}/token`, {
    staleTime: 10_000,
    retry: false,
    enabled: Number.isFinite(communityId) && communityId > 0,
  });
  return { data: query.data ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}
