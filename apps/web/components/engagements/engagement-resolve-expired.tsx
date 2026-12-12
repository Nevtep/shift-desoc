"use client";

import { useEffect, useState } from "react";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import type { Address } from "viem";

import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "../../hooks/useCommunityModules";
import { useEngagementChainState } from "../../hooks/useEngagementChainState";
import { useGraphQLQuery } from "../../hooks/useGraphQLQuery";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { normalizeEngagementStatus } from "../../lib/engagements/engagement-status";
import { formatResolveExpiredError, isResolvableExpired } from "../../lib/engagements/resolve-expired";
import { EngagementQuery, type EngagementQueryResult } from "../../lib/graphql/queries";

type Props = {
  communityId: number;
  engagementId: number;
  /** Indexed (projection) status; the action only exists while it says PENDING. */
  status: string;
  /** Overrides for the post-submit indexer polling (tests). */
  pollIntervalMs?: number;
  timeoutMs?: number;
};

/**
 * Permissionless `Engagements.resolveExpired`: any wallet can reject a PENDING engagement whose
 * verification window has passed. The deadline is not projected by the indexer, so visibility is
 * decided from the chain read; the outcome is confirmed against the indexer after the transaction.
 */
export function EngagementResolveExpired({
  communityId,
  engagementId,
  status,
  pollIntervalMs = 4_000,
  timeoutMs = 90_000
}: Props) {
  const chainId = useChainId();
  const { status: accountStatus, address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: true });
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [timedOut, setTimedOut] = useState(false);

  const isPending = normalizeEngagementStatus(status) === "PENDING";
  const { chain } = useEngagementChainState({ communityId, engagementId, enabled: isPending && !txHash });

  const id = `${communityId}:${engagementId}`;
  const { data } = useGraphQLQuery<
    EngagementQueryResult,
    { id: string; communityId: number; engagementId: number }
  >(["engagement-resolve-expired", id], EngagementQuery, { id, communityId, engagementId }, {
    enabled: txHash !== null && !timedOut,
    refetchInterval: (query) =>
      normalizeEngagementStatus(query.state.data?.engagement?.status) === "REJECTED" ? false : pollIntervalMs
  });
  const indexed = normalizeEngagementStatus(data?.engagement?.status) === "REJECTED";

  useEffect(() => {
    if (!txHash || indexed) return;
    const timer = setTimeout(() => setTimedOut(true), timeoutMs);
    return () => clearTimeout(timer);
  }, [txHash, indexed, timeoutMs]);

  if (txHash) {
    return (
      <div className="card space-y-1 text-sm" role="status" aria-label="resolve-expired-status">
        <p className="text-xs text-muted-foreground">
          Transaction:{" "}
          <a className="underline" href={txExplorerUrl(chainId, txHash)} target="_blank" rel="noreferrer">
            {txHash}
          </a>
        </p>
        {indexed ? (
          <p className="text-emerald-600">Resolved as Rejected. The indexer has projected the outcome.</p>
        ) : timedOut ? (
          <p className="text-amber-600">
            Resolved as Rejected on-chain, but the indexer has not caught up yet. Reload later to see it indexed.
          </p>
        ) : (
          <p className="text-amber-600">Confirmed on-chain, waiting for indexer…</p>
        )}
      </div>
    );
  }

  if (!isPending || !isResolvableExpired(status, chain, Date.now())) return null;

  const isConnected = accountStatus === "connected";

  async function handleResolve() {
    setError(null);
    if (!modules?.engagementsManager) {
      setError("Engagements module is not registered for this community.");
      return;
    }
    if (!publicClient || !address) {
      setError("Connect a wallet to resolve.");
      return;
    }
    const request = {
      address: modules.engagementsManager,
      abi: COMMUNITY_MODULE_ABIS.engagements,
      functionName: "resolveExpired",
      args: [BigInt(engagementId)]
    } as const;
    setIsSending(true);
    try {
      // Simulate first so a revert is shown as a readable reason instead of a failed transaction.
      await publicClient.simulateContract({ ...request, account: address as Address });
      const hash = await writeContractAsync(request);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The resolve transaction reverted on-chain.");
      setTxHash(hash);
    } catch (err) {
      console.error(err);
      setError(formatResolveExpiredError(err));
    } finally {
      setIsSending(false);
    }
  }

  return (
    <div className="card space-y-2">
      <p className="text-sm text-muted-foreground">
        The verification window for this engagement has ended. Anyone can close it: this rejects the engagement and
        frees the participant&apos;s concurrent slot. The participant can then appeal.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="btn-primary"
          disabled={!isConnected || isSending}
          onClick={() => void handleResolve()}
        >
          {isSending ? "Resolving..." : "Expired, resolve"}
        </button>
        {!isConnected ? <span className="text-xs text-destructive">Connect a wallet to resolve.</span> : null}
        {error ? (
          <span role="alert" className="text-xs text-destructive">
            {error}
          </span>
        ) : null}
      </div>
    </div>
  );
}
