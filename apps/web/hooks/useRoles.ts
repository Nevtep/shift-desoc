"use client";

import { useApiQuery } from "./useApiQuery";

export type RoleDto = {
  id: string;
  communityId: number;
  source: "access" | "community";
  roleKey: string;
  account: string;
  active: boolean;
  delay: number;
  updatedAtBlock: string;
};

export function useRoles(communityId: number) {
  const valid = Number.isFinite(communityId) && communityId > 0;
  const query = useApiQuery<{ items: RoleDto[] }>(["roles", communityId], `/communities/${communityId}/roles?limit=200`, {
    staleTime: 10_000,
    retry: false,
    enabled: valid,
  });
  return { roles: query.data?.items ?? [], isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}
