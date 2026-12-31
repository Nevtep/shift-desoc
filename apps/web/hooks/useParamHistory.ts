"use client";

import type { ParamChangeDto } from "../lib/params/history";
import { useApiQuery } from "./useApiQuery";

export function useParamHistory(communityId: number) {
  const valid = Number.isFinite(communityId) && communityId > 0;
  const query = useApiQuery<{ items: ParamChangeDto[] }>(["paramHistory", communityId], `/communities/${communityId}/params/history?limit=50`, {
    staleTime: 10_000,
    retry: false,
    enabled: valid,
  });
  return { items: query.data?.items ?? [], isLoading: query.isLoading, isError: query.isError };
}
