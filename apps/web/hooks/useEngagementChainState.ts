"use client";

import { useMemo } from "react";
import { useChainId, useReadContract } from "wagmi";

import { parseChainAppeal, parseChainEngagement, type ChainAppeal, type ChainEngagement } from "../lib/engagements/chain-state";
import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "./useCommunityModules";

type Params = {
  communityId: number;
  engagementId: number;
  enabled: boolean;
  /** The contract that holds it, when it is not the community's current one (work offers). */
  engagements?: `0x${string}`;
  /** Read again every few seconds until it has a jury, which arrives in somebody else's transaction. */
  waitForJury?: boolean;
};

const JURY_POLL_MS = 5_000;
const pollUntilJury = (parsed: { resolved: boolean; jurors: string[] } | null) => (parsed && (parsed.resolved || parsed.jurors.length > 0) ? false : JURY_POLL_MS);

/** Reads `Engagements.getEngagement` from the community's Engagements module. */
export function useEngagementChainState({ communityId, engagementId, enabled, engagements, waitForJury = false }: Params) {
  const chainId = useChainId();
  const { modules, isError: modulesFailed, refetch: findModules } = useCommunityModules({ communityId, chainId, enabled });
  const address = engagements ?? modules?.engagementsManager;
  // Without the address there is nothing to read: the failed read of the modules is the error (SHI-358)
  const unread = enabled && !address && Boolean(modulesFailed);

  const query = useReadContract({
    address,
    abi: COMMUNITY_MODULE_ABIS.engagements,
    functionName: "getEngagement",
    args: [BigInt(engagementId)],
    query: {
      enabled: enabled && Boolean(address),
      refetchInterval: waitForJury ? (query) => pollUntilJury(parseChainEngagement(query.state.data)) : false
    }
  });

  const chain: ChainEngagement | null = useMemo(() => parseChainEngagement(query.data), [query.data]);
  const refetch = async () => (unread ? findModules?.() : void (await query.refetch()));
  return { chain, isLoading: query.isLoading, isError: unread || query.isError, refetch };
}

/** Reads `Engagements.getAppeal`, again every few seconds until its panel is assigned. */
export function useAppealChainState({ communityId, appealId, enabled }: { communityId: number; appealId: number; enabled: boolean }) {
  const chainId = useChainId();
  const { modules, isError: modulesFailed, refetch: findModules } = useCommunityModules({ communityId, chainId, enabled });
  const address = modules?.engagementsManager;
  const unread = enabled && !address && Boolean(modulesFailed);

  const query = useReadContract({
    address,
    abi: COMMUNITY_MODULE_ABIS.engagements,
    functionName: "getAppeal",
    args: [BigInt(appealId)],
    query: { enabled: enabled && Boolean(address), refetchInterval: (q) => pollUntilJury(parseChainAppeal(q.state.data)) }
  });

  const chain: ChainAppeal | null = useMemo(() => parseChainAppeal(query.data), [query.data]);
  const refetch = async () => (unread ? findModules?.() : void (await query.refetch()));
  return { chain, isLoading: query.isLoading, isError: unread || query.isError, refetch };
}
