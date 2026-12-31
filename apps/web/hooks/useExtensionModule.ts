"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useChainId, usePublicClient } from "wagmi";

import { readExtensionModule } from "../lib/community-extension-modules";
import { getContractConfig } from "../lib/contracts";

/**
 * Address of a module registered in CommunityRegistry.extensionModules, for example
 * `useExtensionModule(communityId, WORK_OFFERS_KEY)`. `address` is undefined while loading, when the community has no
 * such module and when the read failed: use `isLoading` and `isError` to tell them apart.
 */
export function useExtensionModule(communityId: number, key: `0x${string}`) {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const registry = useMemo(() => {
    try {
      return getContractConfig("communityRegistry", chainId).address;
    } catch {
      return null;
    }
  }, [chainId]);
  const query = useQuery({
    queryKey: ["extensionModule", chainId, communityId, key],
    enabled: Boolean(publicClient && registry && Number.isFinite(communityId) && communityId > 0),
    staleTime: 60_000,
    retry: false,
    // react-query rejects an undefined result: null = the community has no such module
    queryFn: async () => (await readExtensionModule(publicClient, registry!, communityId, key)) ?? null
  });
  return { address: query.data ?? undefined, isLoading: query.isLoading, isError: query.isError };
}
