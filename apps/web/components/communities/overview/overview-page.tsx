"use client";

import { ModuleSummary } from "./module-summary";
import { OverviewHeader } from "./overview-header";
import { OverviewState } from "./overview-state";
import { AccessSummary } from "./access-summary";
import { HandoffVerification } from "./handoff-verification";
import { ParameterSummary } from "./parameter-summary";
import { useCommunityOverview } from "../../../hooks/useCommunityOverview";
import { useCommunityOverviewActivity } from "../../../hooks/useCommunityOverviewActivity";
import { ActivityPreviews } from "./activity-previews";
import { TechnicalDetail } from "./technical-detail";
import { SectionTabs } from "./section-tabs";
import { buildSectionTabs } from "../../../lib/community-overview/availability";

export function CommunityOverviewPage({ communityId }: { communityId: number }) {
  const overview = useCommunityOverview(communityId);
  const activity = useCommunityOverviewActivity(communityId, {
    state: overview.indexer.state,
    refetch: overview.indexer.refetch
  });
  const tabs = buildSectionTabs(communityId);

  return (
    <main className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-10">
      <OverviewHeader header={overview.header} />
      <SectionTabs tabs={tabs} />

      {!overview.hasData && !overview.modulesLoading ? <OverviewState type="not-found" /> : null}
      {overview.paramsError ? <OverviewState type="partial-failure" onRetry={() => void overview.indexer.refetch()} /> : null}

      <ActivityPreviews panels={activity.panels} />

      <TechnicalDetail>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <ModuleSummary items={overview.moduleItems} />
          <ParameterSummary items={overview.parameterItems} />
        </div>
        <AccessSummary inspection={overview.accessInspection} loading={overview.accessLoading} />
        <HandoffVerification handoff={overview.handoffVerification} loading={overview.accessLoading} />
      </TechnicalDetail>
    </main>
  );
}
