"use client";

import { CredentialApplicationsQueue } from "./credential-applications-queue";
import { CredentialsAdminPanel } from "./credentials-admin-panel";
import { MemberApplyPanel } from "../applications/member-apply-panel";
import { useAccount } from "wagmi";
import { APPLY_CONFIGS, CREDENTIAL_APPROVER_CONFIG } from "../../lib/applications/applications";
import { CREDENTIAL_ADMIN_CONFIG, useCredentialApplications, useCredentialCourses, useCredentials, useCredentialsReadiness } from "../../hooks/useCredentials";
import { useModuleAdmin, useModuleExecutor } from "../../hooks/useModuleAdmin";
import { courseLabel } from "../../lib/credentials/credentials";
import { getCredentialsI18n } from "../../lib/i18n-credentials";
import { ModuleReadProblem } from "../ui/module-read-notice";

export function CredentialsContainer({ communityId }: { communityId: number }) {
  const t = getCredentialsI18n();
  const credentials = useCredentials(communityId);
  const applications = useCredentialApplications(communityId);
  const { address: wallet } = useAccount();
  const approver = useModuleAdmin(communityId, CREDENTIAL_APPROVER_CONFIG);
  const applier = useModuleExecutor(communityId, APPLY_CONFIGS.credential);
  const courses = useCredentialCourses(communityId);
  const { readiness, enabled, isLoading: readinessLoading } = useCredentialsReadiness(communityId);
  const { authority, execute, chainId, proposal, modulesRead } = useModuleAdmin(communityId, CREDENTIAL_ADMIN_CONFIG);

  if (credentials.isLoading || courses.isLoading || applications.isLoading) return <p className="text-sm text-muted-foreground">{t.loading}</p>;
  if (credentials.isError || courses.isError || applications.isError) return <p role="alert" className="text-sm text-red-700">{t.indexerError}</p>;

  return (
    <div className="space-y-6">
      {enabled && !readinessLoading && readiness.status !== "healthy" ? (
        <p role="status" className="card p-3 text-sm text-amber-700">
          {readiness.status === "lagging" ? "Indexer is behind the chain head; recent changes may not show yet." : "Indexer status is unavailable."}
        </p>
      ) : null}
      <ModuleReadProblem read={modulesRead} />
      <CredentialsAdminPanel
        courses={courses.data?.items ?? []}
        credentials={credentials.data?.items ?? []}
        authority={authority}
        chainId={chainId}
        execute={execute}
        proposal={proposal}
      />
      <MemberApplyPanel
        kind="credential"
        options={(courses.data?.items ?? []).map((c) => ({ id: c.courseId, label: courseLabel(c.courseId), active: c.active }))}
        applications={(applications.data?.items ?? []).flatMap((a) => (a.status === "pending" || a.status === "approved" ? [{ appId: a.appId, applicant: a.applicant, optionId: a.courseId, status: a.status }] : []))}
        wallet={wallet}
        chainId={applier.chainId}
        execute={applier.execute}
      />
      <CredentialApplicationsQueue
        applications={applications.data?.items ?? []}
        authority={{ approveApplication: approver.authority.approveApplication }}
        chainId={approver.chainId}
        execute={approver.execute}
        proposal={approver.proposal}
      />
    </div>
  );
}
