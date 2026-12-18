"use client";

import { useQuery } from "@tanstack/react-query";
import { useChainId, usePublicClient } from "wagmi";
import type { Address } from "viem";

import paramControllerArtifact from "../abis/ParamController.json" assert { type: "json" };
import { PARAM_GROUPS, mapGroupResult } from "../lib/params/groups";
import type { Abi } from "viem";

export const PARAM_CONTROLLER_ABI = paramControllerArtifact.abi as Abi;

export type ParamGroupValues = Record<string, Record<string, string>>;

/** Chain-backed read of every ParamController group for the community (works with the indexer down). */
export function useParamGroups(paramController: Address | undefined, communityId: number) {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const query = useQuery({
    queryKey: ["paramGroups", chainId, paramController, communityId],
    enabled: Boolean(publicClient && paramController && communityId > 0),
    staleTime: 15_000,
    retry: false,
    queryFn: async (): Promise<ParamGroupValues> => {
      const entries = await Promise.all(
        PARAM_GROUPS.map(async (group) => {
          const raw = await publicClient!.readContract({
            address: paramController!,
            abi: PARAM_CONTROLLER_ABI,
            functionName: group.getter,
            args: [BigInt(communityId), ...(group.getterArgs ?? [])],
          });
          return [group.id, mapGroupResult(group, raw)] as const;
        })
      );
      return Object.fromEntries(entries);
    },
  });
  return { values: query.data ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}
