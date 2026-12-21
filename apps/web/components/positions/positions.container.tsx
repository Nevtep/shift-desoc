"use client";

import { PositionsAdminPanel } from "./positions-admin-panel";
import { MemberApplyPanel } from "../applications/member-apply-panel";
import { useAccount } from "wagmi";
import { APPLY_CONFIGS } from "../../lib/applications/applications";
import { roleTypeLabel } from "../../lib/positions/positions";
import { POSITION_ADMIN_CONFIG, usePositionApplications, usePositionTypes, usePositions, usePositionsReadiness } from "../../hooks/usePositions";
import { useModuleAdmin, useModuleExecutor } from "../../hooks/useModuleAdmin";
import { getPositionsI18n } from "../../lib/i18n-positions";
import { ModuleReadProblem } from "../ui/module-read-notice";

export function PositionsContainer({ communityId }: { communityId: number }) {
  const t = getPositionsI18n();
  const positions = usePositions(communityId);
  const types = usePositionTypes(communityId);
  const { address: wallet } = useAccount();
  const applier = useModuleExecutor(communityId, APPLY_CONFIGS.position);
  const applications = usePositionApplications(communityId);
  const { readiness, enabled, isLoading: readinessLoading } = usePositionsReadiness(communityId);
  const { authority, execute, chainId, proposal, modulesRead } = useModuleAdmin(communityId, POSITION_ADMIN_CONFIG);

  if (positions.isLoading || types.isLoading || applications.isLoading) return <p className="text-sm text-muted-foreground">{t.loading}</p>;
  if (positions.isError || types.isError || applications.isError) return <p role="alert" className="text-sm text-red-700">{t.indexerError}</p>;

  return (
    <div className="space-y-6">
      {enabled && !readinessLoading && readiness.status !== "healthy" ? (
        <p role="status" className="card p-3 text-sm text-amber-700">
          {readiness.status === "lagging" ? "Indexer is behind the chain head; recent changes may not show yet." : "Indexer status is unavailable."}
        </p>
      ) : null}
      <ModuleReadProblem read={modulesRead} />
      <PositionsAdminPanel
        types={types.data?.items ?? []}
        applications={applications.data?.items ?? []}
        positions={positions.data?.items ?? []}
        authority={authority}
        chainId={chainId}
        execute={execute}
        proposal={proposal}
      />
      <MemberApplyPanel
        kind="position"
        options={(types.data?.items ?? []).map((p) => ({ id: p.roleTypeId, label: roleTypeLabel(p.roleTypeId), active: p.active }))}
        applications={(applications.data?.items ?? []).flatMap((a) => (a.status === "pending" || a.status === "approved" ? [{ appId: a.appId, applicant: a.applicant, optionId: a.roleTypeId, status: a.status }] : []))}
        wallet={wallet}
        chainId={applier.chainId}
        execute={applier.execute}
      />
    </div>
  );
}
