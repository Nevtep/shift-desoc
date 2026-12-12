"use client";

import { useMemo } from "react";
import { useAccount, useChainId, useReadContract } from "wagmi";

import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "./useCommunityModules";
import { useEngagementChainState } from "./useEngagementChainState";
import { isEngagementVotable } from "../lib/engagements/engagement-status";
import { evaluateVerifyEligibility, type VerifyEligibility } from "../lib/engagements/verify-eligibility";

/**
 * Whether the connected wallet can call `Engagements.verify` on this engagement, decided from the
 * contract reads (`getEngagement` + `hasJurorVoted`). The indexer status only short-circuits the
 * already-resolved case (no chain read needed); it never grants permission.
 */
export function useVerifyEligibility(
  communityId: number,
  engagementId: number,
  indexedStatus: string
): VerifyEligibility {
  const chainId = useChainId();
  const { status, address } = useAccount();
  const connected = status === "connected" && Boolean(address);
  const votable = isEngagementVotable(indexedStatus);
  const { modules } = useCommunityModules({ communityId, chainId, enabled: true });
  const engagements = modules?.engagementsManager;

  const { chain, isError: chainFailed } = useEngagementChainState({ communityId, engagementId, enabled: connected && votable });

  const voted = useReadContract({
    address: engagements,
    abi: COMMUNITY_MODULE_ABIS.engagements,
    functionName: "hasJurorVoted",
    args: address ? [BigInt(engagementId), address] : undefined,
    query: { enabled: connected && votable && Boolean(engagements) && Boolean(chain) }
  });

  const hasVoted = typeof voted.data === "boolean" ? voted.data : null;

  return useMemo(
    () =>
      connected && !votable
        ? ({ allowed: false, reason: "not_pending" } as const)
        : evaluateVerifyEligibility({
        connected,
        wallet: address,
        chain,
        chainFailed,
        hasVoted,
        voteReadFailed: voted.isError,
        nowMs: Date.now()
      }),
    [connected, votable, address, chain, chainFailed, hasVoted, voted.isError]
  );
}
