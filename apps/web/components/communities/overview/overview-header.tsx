import Link from "next/link";
import type { Route } from "next";

import type { OverviewHeaderState } from "../../../lib/community-overview/types";
import { getChromeI18n } from "../../../lib/i18n-chrome";

export function OverviewHeader({ header }: { header: OverviewHeaderState }) {
  const c = getChromeI18n().overview;
  const healthClass = {
    synced: "text-emerald-700",
    lagging: "text-amber-700",
    error: "text-red-700",
    unknown: "text-slate-600"
  }[header.health];

  return (
    <header className="card space-y-4">
      <div className="flex flex-col gap-1">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{c.community}</p>
        <h1 className="text-2xl font-semibold">{header.displayName}</h1>
        <p className="text-sm text-muted-foreground">{c.idLabel} {header.communityId} · {header.network} · {header.environment}</p>
      </div>

      <div className="flex items-center gap-4 text-sm">
        <span className={healthClass}>{c.indexer}: {c.health[header.health]}</span>
        <span className="text-muted-foreground">{c.lastChecked}: {new Date(header.lastCheckedAt).toLocaleString()}</span>
      </div>

      <div className="flex flex-wrap gap-2">
        {header.actions.valuableActions.enabled ? (
          <Link className="btn-outline" href={header.actions.valuableActions.href as Route}>{c.valuableActions}</Link>
        ) : (
          <button className="btn-outline" disabled>
            {c.valuableActions}{header.actions.valuableActions.comingSoon ? c.comingSoonSuffix : ""}
          </button>
        )}
        <Link className="btn-outline" href={`/communities/${header.communityId}/verifiers` as Route}>{c.verifiers}</Link>
        <Link className="btn-outline" href={`/communities/${header.communityId}/verification/elections` as Route}>{c.elections}</Link>
        <Link className="btn-outline" href={`/communities/${header.communityId}/credentials` as Route}>{c.credentials}</Link>
        <Link className="btn-outline" href={`/communities/${header.communityId}/positions` as Route}>{c.positions}</Link>
        {header.actions.viewParameters.enabled ? (
          <Link className="btn-outline" href={header.actions.viewParameters.href as Route}>{c.viewParameters}</Link>
        ) : (
          <button className="btn-outline" disabled>
            {c.viewParameters}{header.actions.viewParameters.comingSoon ? c.comingSoonSuffix : ""}
          </button>
        )}
        {header.actions.editParameters.enabled ? (
          <Link className="btn-secondary" href={header.actions.editParameters.href as Route}>{c.editParameters}</Link>
        ) : (
          <button className="btn-secondary" disabled>
            {c.editParameters}{header.actions.editParameters.comingSoon ? c.comingSoonSuffix : ""}
          </button>
        )}
      </div>
    </header>
  );
}
