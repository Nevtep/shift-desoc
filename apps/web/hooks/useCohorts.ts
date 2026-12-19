"use client";

import { useApiQuery } from "./useApiQuery";
import type { CohortConfigDto, CohortDetailDto, CohortDto } from "../lib/economy/cohorts";

const valid = (communityId: number) => Number.isFinite(communityId) && communityId > 0;

/** Investment rounds (one per cohort) and the community's cohort wiring, newest first. */
export function useCohorts(communityId: number) {
  const query = useApiQuery<{ config: CohortConfigDto | null; items: CohortDto[] }>(["cohorts", communityId], `/communities/${communityId}/cohorts`, {
    staleTime: 10_000,
    retry: false,
    enabled: valid(communityId),
  });
  return {
    cohorts: query.data?.items ?? [],
    config: query.data?.config ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

/** One round: cohort, terms, milestones with their objections, investors and investments. */
export function useCohortDetail(communityId: number, cohortId: number | null) {
  const query = useApiQuery<CohortDetailDto>(["cohort", communityId, cohortId], `/communities/${communityId}/cohorts/${cohortId}`, {
    staleTime: 10_000,
    retry: false,
    enabled: valid(communityId) && cohortId !== null && cohortId > 0,
  });
  return { detail: query.data ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}
