"use client";

import { getFraudI18n } from "../../lib/i18n-fraud";
import type { FraudReportDto } from "../../lib/fraud/fraud";
import { shortAddress } from "../../lib/verifiers/roster";

export function FraudReportList({ reports, empty, showEngagement = false }: { reports: FraudReportDto[]; empty: string; showEngagement?: boolean }) {
  const t = getFraudI18n();
  if (reports.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="divide-y divide-border">
      {reports.map((report) => (
        <li key={report.id} data-testid={`fraud-report-${report.id}`} className="space-y-1 py-2 text-sm">
          <p>
            {showEngagement ? `${t.colEngagement} #${report.engagementId} · ` : ""}
            {t.evidence}: <span className="font-mono text-xs">{report.evidenceCid}</span> · {report.resolved ? t.resolved : t.open}
          </p>
          <ul className="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
            {report.offenders.map((offender) => (
              <li key={offender.address}>
                <span className="font-mono">{shortAddress(offender.address)}</span> — {t.status[offender.status]}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
