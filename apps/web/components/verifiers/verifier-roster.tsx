"use client";

import Link from "next/link";
import type { Route } from "next";

import { VerifierReadinessBanner } from "./verifier-readiness-banner";
import { VerifierStatusChip } from "./verifier-status-chip";
import { useVerifierRoster } from "../../hooks/useVerifiers";
import { getI18n } from "../../lib/i18n";
import { communityVerifiersPath, formatShare, shortAddress } from "../../lib/verifiers/roster";

export type VerifierRosterProps = {
  communityId: number;
  /** Largest panel size among active Valuable Actions; null when unknown. */
  requiredVerifiers: number | null;
};

export function VerifierRoster({ communityId, requiredVerifiers }: VerifierRosterProps) {
  const t = getI18n().verifiers;
  const { data, isLoading, isError, refetch } = useVerifierRoster(communityId);
  const banner = <VerifierReadinessBanner communityId={communityId} />;

  if (isLoading) {
    return (
      <div className="space-y-3">
        {banner}
        <p className="text-sm text-muted-foreground">{t.loading}</p>
      </div>
    );
  }
  if (isError || !data) {
    return (
      <div className="card-tight space-y-3 border-destructive/25">
        {banner}
        <p role="alert" className="text-sm text-red-700">{t.loadFailed}</p>
        <button type="button" className="btn-ghost cursor-pointer text-sm" onClick={() => void refetch()}>
          {t.retry}
        </button>
      </div>
    );
  }

  const { summary, items } = data;
  const emptyMessage =
    requiredVerifiers !== null
      ? t.empty.withRequired.replace("{n}", String(requiredVerifiers))
      : t.empty.withoutRequired;
  const shortfall =
    requiredVerifiers !== null && items.length > 0 && summary.eligibleVerifiers < requiredVerifiers
      ? t.shortfall.replace("{have}", String(summary.eligibleVerifiers)).replace("{n}", String(requiredVerifiers))
      : null;

  return (
    <div className="space-y-5">
      {banner}

      <dl className="grid gap-3 sm:grid-cols-4">
        <SummaryCell label={t.summary.verifiers} value={String(summary.verifiers)} />
        <SummaryCell label={t.summary.eligible} value={String(summary.eligibleVerifiers)} />
        <SummaryCell label={t.summary.banned} value={String(summary.bannedVerifiers)} />
        <SummaryCell label={t.summary.totalPower} value={summary.totalPower} />
      </dl>

      {shortfall ? (
        <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {shortfall}
        </p>
      ) : null}

      {items.length === 0 ? (
        <div className="card-tight space-y-1 border-dashed border-primary/25 text-center">
          <p className="text-sm font-semibold">{t.empty.title}</p>
          <p className="text-sm text-muted-foreground">{emptyMessage}</p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <thead className="text-xs uppercase text-muted-foreground">
              <tr>
                <th className="py-2 pr-3">{t.table.address}</th>
                <th className="py-2 pr-3">{t.table.power}</th>
                <th className="py-2 pr-3">{t.table.share}</th>
                <th className="py-2 pr-3">{t.table.status}</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.verifier} className="border-t border-border">
                  <td className="py-2 pr-3 font-mono text-xs" title={row.verifier}>
                    {shortAddress(row.verifier)}
                  </td>
                  <td className="py-2 pr-3">{row.power}</td>
                  <td className="py-2 pr-3">{row.status === "ACTIVE" ? formatShare(row.shareBps) : "—"}</td>
                  <td className="py-2 pr-3">
                    <VerifierStatusChip status={row.status} />
                  </td>
                  <td className="py-2 text-right">
                    <Link
                      className="text-sm font-semibold text-secondary underline"
                      href={`${communityVerifiersPath(communityId)}/${row.verifier}` as Route}
                    >
                      {t.table.detail}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        {t.source.label}: {t.source.indexer}. {t.source.sourceNote}
      </p>
    </div>
  );
}

function SummaryCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="card-tight">
      <dt className="text-xs uppercase text-muted-foreground">{label}</dt>
      <dd className="text-xl font-semibold text-primary">{value}</dd>
    </div>
  );
}
