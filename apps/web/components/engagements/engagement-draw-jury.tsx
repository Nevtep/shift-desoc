"use client";

import Link from "next/link";
import type { Route } from "next";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import type { Address } from "viem";

import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "../../hooks/useCommunityModules";
import { useEngagementChainState, useJurySeedState } from "../../hooks/useEngagementChainState";
import { useGraphQLQuery } from "../../hooks/useGraphQLQuery";
import { classifyDrawReceipt, evaluateDrawReadiness, formatDrawJuryError, type DrawJuryError } from "../../lib/engagements/draw-jury";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { normalizeEngagementStatus } from "../../lib/engagements/engagement-status";
import { EngagementQuery, type EngagementQueryResult } from "../../lib/graphql/queries";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { communityVerifiersPath } from "../../lib/verifiers/roster";
import { Button } from "../ui/button";

type Props = {
  communityId: number;
  engagementId: number;
  /** Indexed (projection) status; the action only exists while it says PENDING. */
  status: string;
  /** Jurors already projected by the indexer; any means the draw already happened. */
  indexedJurorCount?: number;
  /** Overrides for the post-draw indexer polling (tests). */
  pollIntervalMs?: number;
  timeoutMs?: number;
};

type Outcome = { kind: "drawn"; txHash: string } | { kind: "rearmed"; seedBlock: bigint };

/**
 * Permissionless `Engagements.selectJurors` (no AccessManager check, so no proposal path). Readiness
 * is `block.number > jurySeedBlock`; the write is simulated first and the receipt tells a real draw
 * (JurorsAssigned) from a re-armed seed (only JurySeedCommitted).
 */
export function EngagementDrawJury({
  communityId,
  engagementId,
  status,
  indexedJurorCount = 0,
  pollIntervalMs = 4_000,
  timeoutMs = 90_000
}: Props) {
  const t = getEngagementsUiI18n().drawJury;
  const shared = getEngagementsUiI18n().shared;
  const chainId = useChainId();
  const queryClient = useQueryClient();
  const { status: accountStatus, address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: true });
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<DrawJuryError | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [timedOut, setTimedOut] = useState(false);

  const drawn = outcome?.kind === "drawn";
  const isPending = normalizeEngagementStatus(status) === "PENDING" && indexedJurorCount === 0;
  const { chain } = useEngagementChainState({ communityId, engagementId, enabled: isPending && !drawn });
  const seed = useJurySeedState({ communityId, engagementId, enabled: isPending && !drawn });

  const id = `${communityId}:${engagementId}`;
  const { data } = useGraphQLQuery<EngagementQueryResult, { id: string; communityId: number; engagementId: number }>(
    ["engagement-jury", id],
    EngagementQuery,
    { id, communityId, engagementId },
    {
      enabled: drawn && !timedOut,
      refetchInterval: (query) => ((query.state.data?.jurors?.items.length ?? 0) > 0 ? false : pollIntervalMs)
    }
  );
  const indexed = (data?.jurors?.items.length ?? 0) > 0;

  useEffect(() => {
    if (!drawn || indexed) return;
    const timer = setTimeout(() => setTimedOut(true), timeoutMs);
    return () => clearTimeout(timer);
  }, [drawn, indexed, timeoutMs]);

  if (outcome?.kind === "drawn") {
    return (
      <div className="card space-y-1 text-sm" role="status" aria-label="draw-jury-status">
        <p className="text-emerald-600">{t.drawn}</p>
        <p className="text-xs text-muted-foreground">
          {shared.transaction}:{" "}
          <a className="underline" href={txExplorerUrl(chainId, outcome.txHash)} target="_blank" rel="noreferrer">
            {outcome.txHash}
          </a>
        </p>
        {indexed ? (
          <p className="text-emerald-600">{t.drawnIndexed}</p>
        ) : timedOut ? (
          <p className="text-amber-600">{t.drawnNotIndexed}</p>
        ) : (
          <p className="text-amber-600">{shared.waitingIndexer}</p>
        )}
      </div>
    );
  }

  if (!isPending) return null;
  // The chain is the source of truth for "no jurors yet": hide when it is unreadable, not pending or already drawn.
  if (!chain || chain.status !== "PENDING" || chain.resolved || chain.jurors.length > 0) return null;

  const isConnected = accountStatus === "connected";
  const readiness = evaluateDrawReadiness({ seedBlock: seed.seedBlock, currentBlock: seed.currentBlock });
  const canPress = isConnected && readiness.state === "ready" && !isSending;
  const disabledReason = !isConnected
    ? t.connectWallet
    : readiness.state === "waiting"
      ? t.seedWait(readiness.blocksLeft)
      : readiness.state === "unknown"
        ? t.seedUnknown
        : null;

  async function handleDraw() {
    setError(null);
    setOutcome(null);
    if (!modules?.engagementsManager) {
      setError({ kind: "other", message: shared.engagementsModuleMissing });
      return;
    }
    if (!publicClient || !address) {
      setError({ kind: "other", message: t.connectWallet });
      return;
    }
    const request = {
      address: modules.engagementsManager,
      abi: COMMUNITY_MODULE_ABIS.engagements,
      functionName: "selectJurors",
      args: [BigInt(engagementId)]
    } as const;
    setIsSending(true);
    try {
      // Simulate first so a revert is shown as a readable reason instead of a failed transaction.
      await publicClient.simulateContract({ ...request, account: address as Address });
      const hash = await writeContractAsync(request);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(t.reverted);
      const result = classifyDrawReceipt(receipt.logs, engagementId);
      if (result.kind === "drawn") {
        setOutcome({ kind: "drawn", txHash: hash });
        void queryClient.invalidateQueries({ queryKey: ["engagement"] });
        void queryClient.invalidateQueries({ queryKey: ["engagement-jury"] });
      } else if (result.kind === "rearmed") {
        setOutcome({ kind: "rearmed", seedBlock: result.seedBlock });
        void seed.refetch();
      } else {
        setError({ kind: "other", message: t.reverted });
      }
    } catch (err) {
      console.error(err);
      setError(formatDrawJuryError(err));
    } finally {
      setIsSending(false);
    }
  }

  const errorText = error ? errorMessage(error, t.errors) : null;

  return (
    <div className="card space-y-2" aria-label="draw-jury">
      <p className="text-sm text-muted-foreground">{t.description}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={!canPress} onClick={() => void handleDraw()}>
          {isSending ? t.drawing : t.draw}
        </Button>
        {disabledReason ? (
          <span role="status" className="text-xs text-muted-foreground">
            {disabledReason}
          </span>
        ) : null}
        {errorText ? (
          <span role="alert" className="text-xs text-destructive">
            {errorText}
          </span>
        ) : null}
        {error?.kind === "insufficient-jurors" ? (
          <Link className="text-xs underline" href={communityVerifiersPath(communityId) as Route}>
            {t.addVerifiers}
          </Link>
        ) : null}
      </div>
      {outcome?.kind === "rearmed" ? (
        <p role="status" className="text-xs text-amber-600">
          {t.rearmed(outcome.seedBlock.toString())}
        </p>
      ) : null}
    </div>
  );
}

function errorMessage(error: DrawJuryError, errors: ReturnType<typeof getEngagementsUiI18n>["drawJury"]["errors"]): string {
  switch (error.kind) {
    case "seed-not-reached":
      return errors.seedNotReached;
    case "insufficient-jurors":
      return errors.insufficientJurors;
    case "already-drawn":
      return errors.alreadyDrawn;
    case "not-pending":
      return errors.notPending;
    case "cancelled":
      return errors.cancelled;
    default:
      return error.message;
  }
}
