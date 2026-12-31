import Link from "next/link";
import type { Route } from "next";

import type { ActivityPanelState } from "../../../lib/community-overview/types";
import { getChromeI18n } from "../../../lib/i18n-chrome";

export function ActivityPanel({ panel }: { panel: ActivityPanelState }) {
  const c = getChromeI18n().activity;
  const PANEL_LABELS: Record<ActivityPanelState["domain"], string> = {
    requests: c.requests,
    drafts: c.drafts,
    proposals: c.proposals
  };

  return (
    <article className="rounded-xl border border-border p-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-semibold uppercase tracking-wide">{PANEL_LABELS[panel.domain]}</h3>
        <div className="flex gap-2">
          {panel.viewAll.enabled ? (
            <Link className="btn-ghost" href={panel.viewAll.href as Route}>{c.viewAll}</Link>
          ) : (
            <button className="btn-ghost" disabled>
              {c.viewAll}{panel.viewAll.comingSoon ? c.comingSoon : ""}
            </button>
          )}
          {panel.create.enabled ? (
            <Link className="btn-ghost" href={panel.create.href as Route}>{c.createNew}</Link>
          ) : (
            <button className="btn-ghost" disabled>
              {c.createNew}{panel.create.comingSoon ? c.comingSoon : ""}
            </button>
          )}
        </div>
      </div>

      {panel.state === "loading" ? <p className="text-sm text-muted-foreground">{c.loading}</p> : null}
      {panel.state === "empty" ? <p className="text-sm text-muted-foreground">{c.empty}</p> : null}
      {panel.state === "error" ? <p className="text-sm text-red-700">{c.error}</p> : null}
      {panel.state === "lagging" ? <p className="text-sm text-amber-700">{c.lagging}</p> : null}

      {panel.items.length > 0 ? (
        <ul className="mt-2 space-y-2">
          {panel.items.map((item) => (
            <li key={`${panel.domain}-${item.id}`} className="flex items-center justify-between gap-3 text-sm">
              <span className="truncate">{item.titleOrIdentifier}</span>
              <span className="text-muted-foreground">{item.status}</span>
              <span className="text-muted-foreground">{new Date(item.timestamp).toLocaleDateString()}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}
