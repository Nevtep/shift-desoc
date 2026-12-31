"use client";

import { formatAccuracy, parseVerifierReputation } from "../../lib/verifiers/reputation";
import { getReputationI18n } from "../../lib/i18n-reputation";

/**
 * Votes cast, matches with the final outcome and accuracy (SHI-302 S8). Text only (no colour-only
 * encoding). A missing `reputation` field renders as unavailable, never as zero.
 */
export function VerifierReputation({ reputation }: { reputation: unknown }) {
  const t = getReputationI18n().verifier;
  const data = parseVerifierReputation(reputation);

  return (
    <section className="card-tight space-y-2" role="region" aria-label={t.title}>
      <h2 className="text-lg font-semibold text-primary">{t.title}</h2>
      {data === null ? (
        <p className="text-sm text-muted-foreground">{t.unavailable}</p>
      ) : (
        <>
          {data.votes === 0 ? (
            <p className="text-sm">{t.noVotes}</p>
          ) : (
            <p className="text-sm">{t.matchedOf(data.matches, data.votes)}</p>
          )}
          <dl className="grid gap-3 sm:grid-cols-4">
            <div>
              <dt className="text-xs uppercase text-muted-foreground">{t.votes}</dt>
              <dd className="text-xl font-semibold">{data.votes}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase text-muted-foreground">{t.matches}</dt>
              <dd className="text-xl font-semibold">{data.matches}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase text-muted-foreground">{t.accuracy}</dt>
              <dd className="text-xl font-semibold">{formatAccuracy(data.accuracyBps)}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase text-muted-foreground" title={t.missedHint}>
                {t.missed}
              </dt>
              <dd className="text-xl font-semibold">{data.missed}</dd>
            </div>
          </dl>
        </>
      )}
      <p className="text-xs text-muted-foreground">{t.note}</p>
    </section>
  );
}
