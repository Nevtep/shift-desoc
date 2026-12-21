"use client";

import { EngagementJuryPanel } from "./engagement-jury-panel";
import { FRAUD_ADMIN_CONFIG, useEngagementJury, useFraudReports } from "../../hooks/useJury";
import { useModuleAdmin } from "../../hooks/useModuleAdmin";
import { getFraudI18n } from "../../lib/i18n-fraud";
import { ModuleReadProblem } from "../ui/module-read-notice";

export function EngagementJuryContainer({ communityId, engagementId }: { communityId: number; engagementId: number }) {
  const t = getFraudI18n();
  const jury = useEngagementJury(communityId, engagementId);
  const reports = useFraudReports(communityId, engagementId);
  const { authority, execute, chainId, proposal, modulesRead } = useModuleAdmin(communityId, FRAUD_ADMIN_CONFIG);

  if (jury.isLoading || reports.isLoading) return <p className="text-sm text-muted-foreground">{t.loading}</p>;
  if (jury.isError || reports.isError) return <p role="status" className="text-sm text-red-700">{t.indexerError}</p>;

  return (
    <>
      <ModuleReadProblem read={modulesRead} />
      <EngagementJuryPanel
        engagementId={engagementId}
        selection={jury.data?.selection ?? null}
        jurors={jury.data?.jurors ?? []}
        reports={reports.data?.items ?? []}
        authority={authority}
        chainId={chainId}
        execute={execute}
        proposal={proposal}
      />
    </>
  );
}
