"use client";

import { useMemo } from "react";
import { useBlockNumber, useChainId, useReadContract } from "wagmi";

import { missingAppealVerifiers } from "../lib/engagements/appeal";
import { parseChainAppeal, parseChainEngagement, type ChainAppeal, type ChainEngagement } from "../lib/engagements/chain-state";
import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "./useCommunityModules";

type Params = {
  communityId: number;
  engagementId: number;
  enabled: boolean;
};

/** Reads `Engagements.getEngagement` from the community's Engagements module. */
export function useEngagementChainState({ communityId, engagementId, enabled }: Params) {
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled });
  const address = modules?.engagementsManager;

  const query = useReadContract({
    address,
    abi: COMMUNITY_MODULE_ABIS.engagements,
    functionName: "getEngagement",
    args: [BigInt(engagementId)],
    query: { enabled: enabled && Boolean(address) }
  });

  const chain: ChainEngagement | null = useMemo(() => parseChainEngagement(query.data), [query.data]);
  return { chain, isLoading: query.isLoading, isError: query.isError };
}

/** `Engagements.jurySeedBlock(engagementId)` plus the live block number (SHI-299 draw readiness). */
export function useJurySeedState({ communityId, engagementId, enabled }: Params) {
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled });
  const address = modules?.engagementsManager;
  const active = enabled && Boolean(address);

  const seed = useReadContract({
    address,
    abi: COMMUNITY_MODULE_ABIS.engagements,
    functionName: "jurySeedBlock",
    args: [BigInt(engagementId)],
    query: { enabled: active }
  });
  const block = useBlockNumber({ watch: active, query: { enabled: active } });

  return {
    seedBlock: typeof seed.data === "bigint" ? seed.data : null,
    currentBlock: typeof block.data === "bigint" ? block.data : null,
    isLoading: seed.isLoading || block.isLoading,
    isError: seed.isError || block.isError,
    refetch: seed.refetch
  };
}

/**
 * Verifiers missing to draw an appeal panel for this engagement, read from the chain. Null while a read
 * is loading or after one fails: an unread fact must not become a claim.
 */
export function useMissingAppealVerifiers({
  communityId,
  engagementId,
  valuableActionId,
  participant
}: {
  communityId: number;
  engagementId: number;
  valuableActionId: number;
  participant: string;
}): number | null {
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: true });

  const eligible = useReadContract({
    address: modules?.verifierElection,
    abi: COMMUNITY_MODULE_ABIS.verifierElection,
    functionName: "getEligibleVerifiers",
    query: { enabled: Boolean(modules?.verifierElection) }
  });
  const jurors = useReadContract({
    address: modules?.engagementsManager,
    abi: COMMUNITY_MODULE_ABIS.engagements,
    functionName: "getEngagementJurors",
    args: [BigInt(engagementId)],
    query: { enabled: Boolean(modules?.engagementsManager) }
  });
  const action = useReadContract({
    address: modules?.valuableActionRegistry,
    abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
    functionName: "getValuableAction",
    args: [BigInt(valuableActionId)],
    query: { enabled: Boolean(modules?.valuableActionRegistry) }
  });

  if (!eligible.isSuccess || !jurors.isSuccess || !action.isSuccess) return null;
  const [verifiers] = eligible.data as [string[], bigint[]];
  return missingAppealVerifiers({
    eligible: verifiers,
    originalJurors: jurors.data as string[],
    participant,
    panelSize: Number((action.data as { panelSize: number | bigint }).panelSize)
  });
}

/** `getAppeal(id)` (deadline, jurors) joined with the public `appeals(id)` getter (seedBlock), plus the live block number. */
export function useAppealChainState({
  communityId,
  appealId,
  enabled
}: {
  communityId: number;
  appealId: number;
  enabled: boolean;
}) {
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled });
  const address = modules?.engagementsManager;
  const active = enabled && Boolean(address);

  const appeal = useReadContract({
    address,
    abi: COMMUNITY_MODULE_ABIS.engagements,
    functionName: "getAppeal",
    args: [BigInt(appealId)],
    query: { enabled: active }
  });
  const raw = useReadContract({
    address,
    abi: COMMUNITY_MODULE_ABIS.engagements,
    functionName: "appeals",
    args: [BigInt(appealId)],
    query: { enabled: active }
  });
  const block = useBlockNumber({ watch: active, query: { enabled: active } });

  const chain: ChainAppeal | null = useMemo(() => parseChainAppeal(appeal.data, raw.data), [appeal.data, raw.data]);
  return {
    chain,
    currentBlock: typeof block.data === "bigint" ? block.data : null,
    isLoading: appeal.isLoading,
    isError: appeal.isError,
    refetch: async () => {
      await Promise.all([appeal.refetch(), raw.refetch()]);
    }
  };
}
