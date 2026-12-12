import Link from "next/link";
import type { Route } from "next";

import type { OverviewHeaderState } from "../../../lib/community-overview/types";
import { getI18n } from "../../../lib/i18n";

export function OverviewHeader({ header }: { header: OverviewHeaderState }) {
  const t = getI18n().overviewHeader;
  const healthClass = {
    synced: "text-emerald-700",
    lagging: "text-amber-700",
    error: "text-red-700",
    unknown: "text-slate-600"
  }[header.health];

  return (
    <header className="card space-y-4">
      <div className="flex flex-col gap-1">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{t.community}</p>
        <h1 className="text-2xl font-semibold">{header.displayName}</h1>
        <p className="text-sm text-muted-foreground">ID {header.communityId} · {header.network} · {header.environment}</p>
      </div>

      <div className="flex items-center gap-4 text-sm">
        <span className={healthClass}>{t.indexer}: {t.health[header.health]}</span>
        <span className="text-muted-foreground">{t.lastChecked}: {new Date(header.lastCheckedAt).toLocaleString()}</span>
      </div>

      <div className="flex flex-wrap gap-2">
        {header.actions.valuableActions.enabled ? (
          <Link className="btn-outline" href={header.actions.valuableActions.href as Route}>{t.valuableActions}</Link>
        ) : (
          <button className="btn-outline" disabled>
            {t.valuableActions}{header.actions.valuableActions.comingSoon ? ` (${t.comingSoon})` : ""}
          </button>
        )}
        <Link className="btn-outline" href={`/communities/${header.communityId}/verifiers` as Route}>{t.verifiers}</Link>
        <Link className="btn-outline" href={`/communities/${header.communityId}/verification/elections` as Route}>{t.elections}</Link>
        <Link className="btn-outline" href={`/communities/${header.communityId}/credentials` as Route}>{t.credentials}</Link>
        <Link className="btn-outline" href={`/communities/${header.communityId}/positions` as Route}>{t.positions}</Link>
        {header.actions.viewParameters.enabled ? (
          <Link className="btn-outline" href={header.actions.viewParameters.href as Route}>{t.viewParameters}</Link>
        ) : (
          <button className="btn-outline" disabled>
            {t.viewParameters}{header.actions.viewParameters.comingSoon ? ` (${t.comingSoon})` : ""}
          </button>
        )}
        {header.actions.editParameters.enabled ? (
          <Link className="btn-secondary" href={header.actions.editParameters.href as Route}>{t.editParameters}</Link>
        ) : (
          <button className="btn-secondary" disabled>
            {t.editParameters}{header.actions.editParameters.comingSoon ? ` (${t.comingSoon})` : ""}
          </button>
        )}
      </div>
    </header>
  );
}
