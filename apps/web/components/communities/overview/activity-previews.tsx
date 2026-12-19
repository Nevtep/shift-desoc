import { ActivityPanel } from "./activity-panel";
import type { ActivityPanelState } from "../../../lib/community-overview/types";
import { getChromeI18n } from "../../../lib/i18n-chrome";

export function ActivityPreviews({
  panels
}: {
  panels: {
    requests: ActivityPanelState;
    drafts: ActivityPanelState;
    proposals: ActivityPanelState;
  };
}) {
  const c = getChromeI18n().activity;
  return (
    <section className="card space-y-3">
      <h2 className="text-lg font-semibold">{c.previewsTitle}</h2>
      <div className="grid gap-3 lg:grid-cols-3">
        <ActivityPanel panel={panels.requests} />
        <ActivityPanel panel={panels.drafts} />
        <ActivityPanel panel={panels.proposals} />
      </div>
    </section>
  );
}
