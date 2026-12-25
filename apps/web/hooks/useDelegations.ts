"use client";

import { useApiQuery } from "./useApiQuery";

export type DelegationsDto = {
  delegations: { delegator: string; delegatee: string }[];
  votes: { delegate: string; votes: string }[];
};

export function useDelegations(communityId: number) {
  const valid = Number.isFinite(communityId) && communityId > 0;
  const query = useApiQuery<DelegationsDto>(["delegations", communityId], `/communities/${communityId}/delegations?limit=50`, {
    staleTime: 10_000,
    retry: false,
    enabled: valid,
  });
  return { data: query.data ?? null, isLoading: query.isLoading, isError: query.isError };
}
