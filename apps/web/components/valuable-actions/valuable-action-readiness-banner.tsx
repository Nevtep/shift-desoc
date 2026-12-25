"use client";

import type { ValuableActionReadiness } from "../../hooks/useValuableActionReadiness";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";

type Props = {
  readiness: ValuableActionReadiness;
};

export function ValuableActionReadinessBanner({ readiness }: Props) {
  const t = getEngagementsUiI18n().valuableActions.readiness;
  const color = readiness.status === "healthy" ? "text-emerald-600" : readiness.status === "lagging" ? "text-amber-600" : "text-red-600";
  return (
    <section className="card p-3" aria-label="valuable-action-readiness-banner">
      <p className={`text-sm font-medium ${color}`}>{t.label}: {readiness.status}</p>
      <p className="text-xs text-muted-foreground">{readiness.details || t.noDetails}</p>
    </section>
  );
}
