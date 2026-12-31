"use client";

import { useQuery } from "@tanstack/react-query";
import { useChainId, usePublicClient } from "wagmi";

import type { ValuableActionDto } from "../lib/graphql/queries";
import { isZeroRef, normalizeProposer, type PendingValuableAction } from "../lib/valuable-actions/pending";
import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "./useCommunityModules";

/**
 * Pending state is canonical on chain (`pendingValuableActions`, `pendingProposer`, `pendingExpiresAt`);
 * the indexer catalog only narrows which ids are worth reading (anything not yet active).
 */
export function useValuableActionPending(communityId: number, actions: ValuableActionDto[]) {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const registry = modules?.valuableActionRegistry;
  const candidates = actions.filter((action) => !action.isActive);
  const candidateKey = candidates.map((action) => action.actionId).join(",");

  return useQuery<PendingValuableAction[]>({
    queryKey: ["valuable-action-pending", communityId, registry, candidateKey],
    enabled: Boolean(registry && publicClient) && communityId > 0,
    staleTime: 10_000,
    retry: false,
    queryFn: async () => {
      if (!registry || !publicClient) return [];
      const read = (functionName: string, actionId: number) =>
        publicClient.readContract({
          address: registry,
          abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
          functionName,
          args: [BigInt(actionId)],
        } as never) as Promise<unknown>;

      const rows = await Promise.all(
        candidates.map(async (action) => {
          const proposalRef = await read("pendingValuableActions", action.actionId);
          if (isZeroRef(proposalRef)) return null;
          const [proposer, expiresAt] = await Promise.all([
            read("pendingProposer", action.actionId),
            read("pendingExpiresAt", action.actionId),
          ]);
          return {
            actionId: action.actionId,
            title: action.title,
            proposalRef: String(proposalRef),
            proposer: normalizeProposer(proposer),
            expiresAt: Number(expiresAt ?? 0),
          } satisfies PendingValuableAction;
        })
      );
      return rows.filter((row): row is PendingValuableAction => row !== null);
    },
  });
}
