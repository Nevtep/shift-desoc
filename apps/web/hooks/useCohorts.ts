"use client";

import { useApiQuery } from "./useApiQuery";
import type { CohortDto, CohortInvestorDto } from "../lib/economy/cohorts";

const valid = (communityId: number) => Number.isFinite(communityId) && communityId > 0;

export function useCohorts(communityId: number) {
  const query = useApiQuery<{ items: CohortDto[] }>(["cohorts", communityId], `/communities/${communityId}/cohorts`, {
    staleTime: 10_000,
    retry: false,
    enabled: valid(communityId),
  });
  return { cohorts: query.data?.items ?? [], isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}

export function useCohortDetail(communityId: number, cohortId: number | null) {
  const query = useApiQuery<{ cohort: CohortDto; investors: CohortInvestorDto[] }>(
    ["cohort", communityId, cohortId],
    `/communities/${communityId}/cohorts/${cohortId}`,
    { staleTime: 10_000, retry: false, enabled: valid(communityId) && cohortId !== null }
  );
  return { detail: query.data ?? null, isLoading: query.isLoading, isError: query.isError };
}
