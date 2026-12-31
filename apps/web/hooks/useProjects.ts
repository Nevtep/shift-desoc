"use client";

import { useApiQuery } from "./useApiQuery";
import type { ProjectsResponse } from "../lib/projects/projects";

export function useProjects(communityId: number) {
  const q = useApiQuery<ProjectsResponse>(["projects", communityId], `/communities/${communityId}/projects`, {
    staleTime: 10_000,
    retry: false,
    enabled: communityId > 0,
  });
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}
