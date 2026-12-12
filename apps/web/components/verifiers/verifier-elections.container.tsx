"use client";

import Link from "next/link";
import type { Route } from "next";

import { useApiQuery } from "../../hooks/useApiQuery";
import { describeSetUpdate, type SetUpdateDto } from "../../lib/verifiers/elections";
import { getElectionsI18n } from "../../lib/i18n-elections";

export function VerifierElectionsContainer({ communityId }: { communityId: number }) {
  const t = getElectionsI18n();
  const query = useApiQuery<{ items: SetUpdateDto[] }>(["verifier-set-updates", communityId], `/communities/${communityId}/verifier-set-updates`, {
    staleTime: 15_000,
    retry: false,
    enabled: Number.isFinite(communityId) && communityId > 0
  });

  return (
    <div className="space-y-4">
      <p className="card p-3 text-sm text-muted-foreground">{t.notice}</p>
      <section className="card space-y-3" aria-label="verifier-set-updates">
        <h2 className="text-xl font-semibold text-primary">{t.history}</h2>
        {query.isLoading ? <p className="text-sm text-muted-foreground">{t.loading}</p> : null}
        {query.isError ? <p role="status" className="text-sm text-red-700">{t.indexerError}</p> : null}
        {query.data && query.data.items.length === 0 ? <p className="text-sm text-muted-foreground">{t.empty}</p> : null}
        <ul className="divide-y divide-border">
          {(query.data?.items ?? []).map((update) => (
            <li key={update.id} className="space-y-1 py-2 text-sm">
              <p>
                {update.current ? <strong>{t.current} — </strong> : null}
                {describeSetUpdate(update)}
              </p>
              <p className="text-xs text-muted-foreground">
                {t.block} {update.blockNumber} · {new Date(update.occurredAt).toISOString().slice(0, 10)}
                {update.reasonCid ? ` · ${t.reason}: ${update.reasonCid}` : ""}
              </p>
            </li>
          ))}
        </ul>
      </section>
      <Link className="btn-outline" href={`/communities/${communityId}/verifiers` as Route}>{t.manage}</Link>
    </div>
  );
}
