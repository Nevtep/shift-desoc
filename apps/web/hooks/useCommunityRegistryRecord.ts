"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useChainId, usePublicClient } from "wagmi";

import { getContractConfig } from "../lib/contracts";

export type CommunityRegistryRecord = {
  name: string;
  description: string;
  metadataURI: string;
  active: boolean;
  parentCommunityId: bigint;
};

export function useCommunityRegistryRecord(communityId: number) {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const registry = useMemo(() => {
    try {
      return getContractConfig("communityRegistry", chainId);
    } catch {
      return null;
    }
  }, [chainId]);
  const query = useQuery({
    queryKey: ["communityRegistryRecord", chainId, communityId],
    enabled: Boolean(publicClient && registry && communityId > 0),
    staleTime: 15_000,
    retry: false,
    queryFn: async (): Promise<CommunityRegistryRecord> => {
      const raw = (await publicClient!.readContract({
        address: registry!.address,
        abi: registry!.abi,
        functionName: "getCommunity",
        args: [BigInt(communityId)],
      })) as CommunityRegistryRecord;
      return {
        name: raw.name,
        description: raw.description,
        metadataURI: raw.metadataURI,
        active: raw.active,
        parentCommunityId: raw.parentCommunityId,
      };
    },
  });
  return { registry, record: query.data ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}
