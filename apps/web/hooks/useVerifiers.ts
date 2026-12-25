"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";

import { useApiQuery } from "./useApiQuery";
import { mapEngagementReadiness } from "./useEngagementReadiness";
import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "./useCommunityModules";
import { requiredVerifiersFromPanelSizes, type VerifierDetail, type VerifierRoster } from "../lib/verifiers/roster";

const validCommunity = (communityId: number) => Number.isFinite(communityId) && communityId > 0;

export function useVerifierRoster(communityId: number) {
  return useApiQuery<VerifierRoster>(["verifier-roster", communityId], `/communities/${communityId}/verifiers`, {
    staleTime: 15_000,
    retry: false,
    enabled: validCommunity(communityId)
  });
}

export function useVerifierDetail(communityId: number, address: string) {
  return useApiQuery<VerifierDetail>(
    ["verifier-detail", communityId, address.toLowerCase()],
    `/communities/${communityId}/verifiers/${address.toLowerCase()}`,
    { staleTime: 15_000, retry: false, enabled: validCommunity(communityId) && /^0x[0-9a-fA-F]{40}$/.test(address) }
  );
}

export function useVerifierReadiness(communityId: number) {
  const enabled = validCommunity(communityId);
  const query = useApiQuery<Record<string, string | null>>(
    ["verifier-readiness", communityId],
    `/communities/${communityId}/verifiers/readiness`,
    { staleTime: 15_000, retry: false, refetchInterval: 30_000, enabled }
  );
  const readiness = useMemo(
    () => (query.isError ? mapEngagementReadiness(null) : mapEngagementReadiness(query.data)),
    [query.data, query.isError]
  );
  return { ...query, readiness, enabled };
}

/**
 * Largest `panelSize` among the community's active Valuable Actions, read on-chain
 * (the indexer does not project panel size). Null when unknown or there is no active action.
 */
export function useRequiredVerifiers(communityId: number) {
  const publicClient = usePublicClient();
  const { modules } = useCommunityModules({ communityId, enabled: validCommunity(communityId) });
  const registry = modules?.valuableActionRegistry;
  const query = useQuery<number | null>({
    queryKey: ["required-verifiers", communityId, registry],
    enabled: Boolean(publicClient && registry),
    staleTime: 30_000,
    retry: false,
    queryFn: async () => {
      const abi = COMMUNITY_MODULE_ABIS.valuableActionRegistry;
      const ids = (await publicClient!.readContract({
        address: registry!,
        abi,
        functionName: "getActiveValuableActions"
      })) as bigint[];
      const sizes = await Promise.all(
        ids.map(async (id) => {
          const action = (await publicClient!.readContract({
            address: registry!,
            abi,
            functionName: "getValuableAction",
            args: [id]
          })) as { panelSize?: number | bigint };
          return Number(action?.panelSize ?? 0);
        })
      );
      return requiredVerifiersFromPanelSizes(sizes);
    }
  });
  return { required: query.data ?? null, isLoading: query.isLoading };
}
