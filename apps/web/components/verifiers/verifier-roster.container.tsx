"use client";

import { VerifierAdminPanel } from "./verifier-admin-panel";
import { VerifierRoster } from "./verifier-roster";
import { useRequiredVerifiers, useVerifierRoster } from "../../hooks/useVerifiers";
import { useVerifierAdminAuthority, useVerifierElectionExecutor, useVerifierGovernanceProposal } from "../../hooks/useVerifierAdmin";

export function VerifierRosterContainer({ communityId }: { communityId: number }) {
  const { required } = useRequiredVerifiers(communityId);
  const roster = useVerifierRoster(communityId);
  const authority = useVerifierAdminAuthority(communityId);
  const { execute, chainId } = useVerifierElectionExecutor(communityId);
  const proposal = useVerifierGovernanceProposal(communityId);

  return (
    <div className="space-y-8">
      <VerifierRoster communityId={communityId} requiredVerifiers={required} />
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
