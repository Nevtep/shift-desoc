"use client";

import { FraudReportList } from "./fraud-report-list";
import { useFraudReports } from "../../hooks/useJury";
import { getFraudI18n } from "../../lib/i18n-fraud";

export function CommunityFraudReports({ communityId }: { communityId: number }) {
  const t = getFraudI18n();
  const reports = useFraudReports(communityId);
  if (reports.isLoading) return null;
  return (
    <section className="card space-y-3" aria-label="community-fraud-reports">
      <h2 className="text-xl font-semibold text-primary">{t.communityTitle}</h2>
      {reports.isError ? (
        <p role="status" className="text-sm text-red-700">{t.indexerError}</p>
      ) : (
        <FraudReportList reports={reports.data?.items ?? []} empty={t.noReportsCommunity} showEngagement />
      )}
    </section>
  );
}
