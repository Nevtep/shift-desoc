"use client";

import Link from "next/link";
import type { Route } from "next";
import { useState } from "react";
import { useAccount, useChainId } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { CREDENTIAL_MANAGER_ABI, useIsMember, useMembers } from "../../hooks/useMembers";
import { getMembersI18n } from "../../lib/i18n-members";
import { getReputationI18n } from "../../lib/i18n-reputation";
import { publicProfilePath } from "../../lib/profile/reputation";
import { MEMBER_COURSE_ID, shortAddress } from "../../lib/members/members";
import { ModuleCallForm } from "../admin/module-call-form";
import { MembershipBadge } from "./membership-badge";
import { TxButton } from "./tx-button";
import { moduleReadFallback } from "../ui/module-read-notice";

export function MembersPanel({ communityId }: { communityId: number }) {
  const t = getMembersI18n();
  const profileLabel = getReputationI18n().profile.memberProfileLink;
  const chainId = useChainId();
  const account = useAccount();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesRead;
  const credentialManager = modules?.credentialManager;
  const { isMember } = useIsMember(credentialManager, account.address);
  const active = useMembers(communityId, "member");
  const requests = useMembers(communityId, "requested");
  const [reviewing, setReviewing] = useState<string | null>(null);
  const myRequestPending = requests.members.some((m) => m.account.toLowerCase() === account.address?.toLowerCase());

  const formLabels = {
    title: t.approveTitle,
    submitDirect: t.approveDirect,
    submitGovernance: t.approveGov,
    authorityVerified: "✓",
    authorityGovernance: "Governance",
    authorityChecking: t.loading,
    walletDisconnected: t.walletDisconnected,
    moduleMissing: t.moduleMissing,
    success: t.joinSent,
    draftSaved: "OK",
    draftFailed: t.txFailed,
    governanceLink: "→",
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <MembershipBadge communityId={communityId} />
        <Link className="text-sm underline" href={`/communities/${communityId}/members/invitations` as Route}>
          {t.invitationsTitle}
        </Link>
      </div>

      {moduleReadFallback(modulesRead, credentialManager, <p role="alert">{t.moduleMissing}</p>)}

      {credentialManager && account.status === "connected" && isMember === false ? (
        <section className="card-tight flex flex-wrap items-center gap-3">
          {myRequestPending ? (
            <p>{t.joinPending}</p>
          ) : (
            <TxButton
              address={credentialManager}
              abi={CREDENTIAL_MANAGER_ABI}
              functionName="applyForCredential"
              args={[MEMBER_COURSE_ID, "0x"]}
              label={t.joinButton}
              successLabel={t.joinSent}
              failedLabel={t.txFailed}
              onDone={() => void requests.refetch()}
            />
          )}
        </section>
      ) : null}

      <section className="card-tight overflow-x-auto">
        <h2 className="mb-2 text-lg font-semibold">{t.memberList}</h2>
        {active.isLoading ? <p>{t.loading}</p> : null}
        {active.isError ? <p role="alert">{t.indexerError}</p> : null}
        {!active.isLoading && !active.isError && active.members.length === 0 ? <p>{t.noMembers}</p> : null}
        {active.members.length > 0 ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left">
                <th className="py-1">{t.colAccount}</th>
              </tr>
            </thead>
            <tbody>
              {active.members.map((m) => (
                <tr key={m.id} data-testid="member-row">
                  <td className="py-1 font-mono">
                    <Link
                      className="underline"
                      href={publicProfilePath(m.account) as Route}
                      aria-label={profileLabel(shortAddress(m.account))}
                    >
                      {shortAddress(m.account)}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>

      <section className="card-tight space-y-3 overflow-x-auto">
        <h2 className="text-lg font-semibold">{t.requests}</h2>
        {requests.isError ? <p role="alert">{t.indexerError}</p> : null}
        {!requests.isLoading && !requests.isError && requests.members.length === 0 ? <p>{t.noRequests}</p> : null}
        <ul className="space-y-2">
          {requests.members.map((m) => (
            <li key={m.id} data-testid="request-row" className="flex flex-wrap items-center gap-3">
              <Link
                className="font-mono text-sm underline"
                href={publicProfilePath(m.account) as Route}
                aria-label={profileLabel(shortAddress(m.account))}
              >
                {shortAddress(m.account)}
              </Link>
              <button className="btn-ghost" onClick={() => setReviewing(m.account)}>
                {t.reviewButton}
              </button>
            </li>
          ))}
        </ul>
        {reviewing ? (
          <ModuleCallForm
            key={reviewing}
            communityId={communityId}
            targetId="credentialManager"
            target={credentialManager}
            accessManager={modules?.accessManager}
            abi={CREDENTIAL_MANAGER_ABI}
            functionName="grantCredential"
            fields={[{ name: "applicant", label: t.applicantLabel, kind: "address", defaultValue: reviewing }]}
            buildArgs={(v) => [MEMBER_COURSE_ID, v.applicant]}
            summary={(v) => `${t.summaryApprove} ${String(v.applicant)}`}
            labels={formLabels}
            onSuccess={() => void Promise.all([requests.refetch(), active.refetch()])}
          />
        ) : null}
      </section>
    </div>
  );
}
