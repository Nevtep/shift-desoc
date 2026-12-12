"use client";

import { CredentialsAdminPanel } from "./credentials-admin-panel";
import { CREDENTIAL_ADMIN_CONFIG, useCredentialCourses, useCredentials, useCredentialsReadiness } from "../../hooks/useCredentials";
import { useModuleAdminAuthority, useModuleExecutor, useModuleGovernanceProposal } from "../../hooks/useModuleAdmin";
import { getCredentialsI18n } from "../../lib/i18n-credentials";

export function CredentialsContainer({ communityId }: { communityId: number }) {
  const t = getCredentialsI18n();
  const credentials = useCredentials(communityId);
  const courses = useCredentialCourses(communityId);
  const { readiness, enabled, isLoading: readinessLoading } = useCredentialsReadiness(communityId);
  const authority = useModuleAdminAuthority(communityId, CREDENTIAL_ADMIN_CONFIG);
  const { execute, chainId } = useModuleExecutor(communityId, CREDENTIAL_ADMIN_CONFIG);
  const proposal = useModuleGovernanceProposal(communityId, CREDENTIAL_ADMIN_CONFIG.targetId);

  if (credentials.isLoading || courses.isLoading) return <p className="text-sm text-muted-foreground">{t.loading}</p>;
  if (credentials.isError || courses.isError) return <p role="alert" className="text-sm text-red-700">{t.indexerError}</p>;

  return (
    <div className="space-y-6">
      {enabled && !readinessLoading && readiness.status !== "healthy" ? (
        <p role="status" className="card p-3 text-sm text-amber-700">
          {readiness.status === "lagging" ? "Indexer is behind the chain head; recent changes may not show yet." : "Indexer status is unavailable."}
        </p>
      ) : null}
      <CredentialsAdminPanel
        courses={courses.data?.items ?? []}
        credentials={credentials.data?.items ?? []}
        authority={authority}
        chainId={chainId}
        execute={execute}
        proposal={proposal}
      />
    </div>
  );
}
