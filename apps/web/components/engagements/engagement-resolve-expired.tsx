"use client";

import { useEffect, useState } from "react";
import { useAccount, useChainId, usePublicClient } from "wagmi";
import type { Address } from "viem";

import { useWriteContract } from "../../hooks/useWriteContract";
import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "../../hooks/useCommunityModules";
import { useEngagementChainState } from "../../hooks/useEngagementChainState";
import { useGraphQLQuery } from "../../hooks/useGraphQLQuery";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { normalizeEngagementStatus } from "../../lib/engagements/engagement-status";
import { formatResolveExpiredError, isResolvableExpired } from "../../lib/engagements/resolve-expired";
import { EngagementQuery, type EngagementQueryResult } from "../../lib/graphql/queries";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { Button } from "../ui/button";
import { moduleMissingText } from "../../lib/community-module-read";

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
  const t = getEngagementsUiI18n().resolveExpired;
  const shared = getEngagementsUiI18n().shared;
  const chainId = useChainId();
  const { status: accountStatus, address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: true });
  const { modules } = modulesRead;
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
          {shared.transaction}:{" "}
          <a className="underline" href={txExplorerUrl(chainId, txHash)} target="_blank" rel="noreferrer">
            {txHash}
          </a>
        </p>
        {indexed ? (
          <p className="text-emerald-600">{t.resolvedIndexed}</p>
        ) : timedOut ? (
          <p className="text-amber-600">
            {t.resolvedNotIndexed}
          </p>
        ) : (
          <p className="text-amber-600">{shared.waitingIndexer}</p>
        )}
      </div>
    );
  }

  if (!isPending || !isResolvableExpired(status, chain, Date.now())) return null;

  const isConnected = accountStatus === "connected";

  async function handleResolve() {
    setError(null);
    if (!modules?.engagementsManager) {
      setError(moduleMissingText(modulesRead, shared.engagementsModuleMissing));
      return;
    }
    if (!publicClient || !address) {
      setError(t.connectWallet);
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
      if (receipt.status !== "success") throw new Error(t.reverted);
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
        {t.description}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button
 type="button"

 disabled={!isConnected || isSending}
 onClick={() => void handleResolve()}
 >
          {isSending ? t.resolving : t.resolve}
        </Button>
        {!isConnected ? <span className="text-xs text-destructive">{t.connectWallet}</span> : null}
        {error ? (
          <span role="alert" className="text-xs text-destructive">
            {error}
          </span>
        ) : null}
      </div>
    </div>
  );
}
