"use client";

import { useApiQuery } from "./useApiQuery";

export type SbtAddOnRow = { id: string; addOn: string; active: boolean };
export type SbtAddOnFailureRow = { id: string; addOn: string; tokenId: number; ended: boolean; txHash: string; blockNumber: string };
export type SbtAddOnsResponse = { communityId: number; items: SbtAddOnRow[] };
export type SbtAddOnFailuresResponse = { communityId: number; items: SbtAddOnFailureRow[]; nextOffset: number };

const options = { staleTime: 10_000, retry: false } as const;

/** Add-ons registered on the community's SBT (indexer read model). */
export function useSbtAddOns(communityId: number) {
  const q = useApiQuery<SbtAddOnsResponse>(["sbt-add-ons", communityId], `/communities/${communityId}/sbt-add-ons`, {
    ...options,
    enabled: communityId > 0,
  });
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}

/** Most recent notices an add-on failed to take. */
export function useSbtAddOnFailures(communityId: number) {
  const q = useApiQuery<SbtAddOnFailuresResponse>(
    ["sbt-add-on-failures", communityId],
    `/communities/${communityId}/sbt-add-on-failures?limit=20`,
    { ...options, enabled: communityId > 0 }
  );
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}
