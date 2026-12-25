"use client";

import { CommunityFraudReports } from "../fraud/community-fraud-reports";
import { VerifierAdminPanel } from "./verifier-admin-panel";
import { VerifierRoster } from "./verifier-roster";
import { useRequiredVerifiers, useVerifierRoster } from "../../hooks/useVerifiers";
import { useModuleAdmin } from "../../hooks/useModuleAdmin";
import { VERIFIER_ADMIN_CONFIG } from "../../hooks/useVerifierAdmin";
import { ModuleReadProblem } from "../ui/module-read-notice";

export function VerifierRosterContainer({ communityId }: { communityId: number }) {
  const { required } = useRequiredVerifiers(communityId);
  const roster = useVerifierRoster(communityId);
  const { authority, execute, chainId, proposal, modulesRead } = useModuleAdmin(communityId, VERIFIER_ADMIN_CONFIG);

  return (
    <div className="space-y-8">
      <ModuleReadProblem read={modulesRead} />
      <VerifierRoster communityId={communityId} requiredVerifiers={required} />
      <CommunityFraudReports communityId={communityId} />
      {roster.data ? (
        <VerifierAdminPanel
          roster={roster.data.items}
          requiredVerifiers={required}
          authority={authority}
          chainId={chainId}
          execute={execute}
          proposal={proposal}
        />
      ) : null}
    </div>
  );
}
