"use client";

import { useApiQuery } from "./useApiQuery";

export type AddonDto = {
  id: string;
  communityId: number;
  addon: string;
  active: boolean;
  failedCalls: number;
  lastFailedTokenId: string | null;
  lastFailedNotice: string | null;
  lastFailedAt: string | null;
  updatedAt: string;
};

/** Add-ons told about the community's SBTs (SHI-329), removed ones included. */
export function useAddons(communityId: number) {
  const q = useApiQuery<{ communityId: number; items: AddonDto[] }>(["addons", communityId], `/communities/${communityId}/addons`, {
    staleTime: 10_000,
    retry: false,
    enabled: communityId > 0,
  });
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}
