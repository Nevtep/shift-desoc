"use client";

import { useMemo } from "react";
import type { Abi } from "viem";

import positionManagerArtifact from "../abis/PositionManager.json" assert { type: "json" };
import { useApiQuery } from "./useApiQuery";
import { mapEngagementReadiness } from "./useEngagementReadiness";
import type { ModuleAdminConfig } from "./useModuleAdmin";
import type { PositionApplicationDto, PositionDto, PositionTypeDto } from "../lib/positions/positions";

export const POSITION_MANAGER_ABI = positionManagerArtifact.abi as Abi;

const valid = (communityId: number) => Number.isFinite(communityId) && communityId > 0;

export const POSITION_ADMIN_CONFIG: ModuleAdminConfig<"definePositionType" | "setPositionTypeMembershipGrant" | "approveApplication" | "closePosition"> = {
  moduleKey: "positionManager",
  targetId: "positionManager",
  abi: POSITION_MANAGER_ABI,
  functions: ["definePositionType", "setPositionTypeMembershipGrant", "approveApplication", "closePosition"],
  invalidate: ["positions", "position-types", "position-applications", "positions-readiness"]
};

export function usePositions(communityId: number) {
  return useApiQuery<{ items: PositionDto[] }>(["positions", communityId], `/communities/${communityId}/positions?limit=200`, {
    staleTime: 15_000, retry: false, enabled: valid(communityId)
  });
}

export function usePositionTypes(communityId: number) {
  return useApiQuery<{ items: PositionTypeDto[] }>(["position-types", communityId], `/communities/${communityId}/position-types`, {
    staleTime: 15_000, retry: false, enabled: valid(communityId)
  });
}

export function usePositionApplications(communityId: number) {
  return useApiQuery<{ items: PositionApplicationDto[] }>(
    ["position-applications", communityId],
    `/communities/${communityId}/position-applications?status=pending`,
    { staleTime: 15_000, retry: false, enabled: valid(communityId) }
  );
}

export function usePositionsReadiness(communityId: number) {
  const enabled = valid(communityId);
  const query = useApiQuery<Record<string, string | null>>(
    ["positions-readiness", communityId],
    `/communities/${communityId}/positions/readiness`,
    { staleTime: 15_000, retry: false, refetchInterval: 30_000, enabled }
  );
  const readiness = useMemo(
    () => (query.isError ? mapEngagementReadiness(null) : mapEngagementReadiness(query.data)),
    [query.data, query.isError]
  );
  return { ...query, readiness, enabled };
}
