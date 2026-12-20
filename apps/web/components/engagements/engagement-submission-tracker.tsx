"use client";

import Link from "next/link";
import type { Route } from "next";
import { useEffect, useState } from "react";

import { useGraphQLQuery } from "../../hooks/useGraphQLQuery";
import { engagementPath } from "../../lib/engagements/engagement-id";
import { EngagementQuery, type EngagementQueryResult } from "../../lib/graphql/queries";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { JuryStatus } from "./jury-status";

type Props = {
  txHash: string;
  communityId: number;
  /** null when the receipt did not expose the EngagementSubmitted event. */
  engagementId: number | null;
  /** The contract it was submitted to. */
  engagements?: `0x${string}`;
  pollIntervalMs?: number;
  timeoutMs?: number;
};

/**
 * Tracks an already-confirmed `Engagements.submit` until the indexer projects it.
 * Nothing is persisted locally: the only source of truth polled is the indexer itself.
 */
export function EngagementSubmissionTracker({
  txHash,
  communityId,
  engagementId,
  engagements,
  pollIntervalMs = 4_000,
  timeoutMs = 90_000
}: Props) {
  const t = getEngagementsUiI18n().tracker;
  const shared = getEngagementsUiI18n().shared;
  const [timedOut, setTimedOut] = useState(false);
  const id = engagementId === null ? null : `${communityId}:${engagementId}`;

  const { data } = useGraphQLQuery<
    EngagementQueryResult,
    { id: string; communityId: number; engagementId: number }
  >(
    ["engagement-submission", id],
    EngagementQuery,
    id === null ? undefined : { id, communityId, engagementId: engagementId as number },
    {
      enabled: id !== null && !timedOut,
      refetchInterval: (query) => (query.state.data?.engagement ? false : pollIntervalMs)
    }
  );

  const indexed = Boolean(data?.engagement);

  useEffect(() => {
    if (indexed || id === null) return;
    const timer = setTimeout(() => setTimedOut(true), timeoutMs);
    return () => clearTimeout(timer);
  }, [indexed, id, timeoutMs]);

  const detailHref = id === null ? null : (engagementPath(communityId, engagementId as number) as Route);

  return (
    <div className="mt-3 space-y-3 text-sm">
      <div className="space-y-1" role="status" aria-label="engagement-submission-status">
        <p className="break-all text-xs text-muted-foreground">{shared.transaction}: {txHash}</p>
        {id === null ? (
          <p className="text-emerald-600">
            {t.confirmedNoId}
          </p>
        ) : indexed ? (
          <p className="text-emerald-600">
            {t.indexed}{" "}
            <Link className="underline" href={detailHref as Route}>
              {t.openEngagement(engagementId)}
            </Link>
          </p>
        ) : timedOut ? (
          <p className="text-amber-600">
            {t.stillNotIndexed}{" "}
            <Link className="underline" href={detailHref as Route}>
              {t.viewFromChain(engagementId)}
            </Link>
          </p>
        ) : (
          <p className="text-amber-600">{shared.waitingIndexer}</p>
        )}
      </div>
      {id !== null ? (
        <JuryStatus
          communityId={communityId}
          engagementId={engagementId as number}
          engagements={engagements}
          status={data?.engagement?.status ?? "PENDING"}
          indexedJurorCount={data?.jurors?.items.length ?? 0}
          resolvedAt={data?.engagement?.resolvedAt}
        />
      ) : null}
    </div>
  );
}
