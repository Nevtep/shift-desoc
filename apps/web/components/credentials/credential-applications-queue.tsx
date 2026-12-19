"use client";

import { useState } from "react";

import { buildApproveCredentialCall } from "../../lib/applications/applications";
import { courseLabel, explainCredentialRevert } from "../../lib/credentials/credentials";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { getApplicationsI18n } from "../../lib/i18n-applications";
import { shortAddress } from "../../lib/verifiers/roster";

type DirectAuthorityStatus = "unknown" | "verified" | "delayed" | "unauthorized" | "unavailable";
type ApproveCall = ReturnType<typeof buildApproveCredentialCall>;

export type CredentialApplication = { appId: string; applicant: string; courseId: string; status: "pending" | "approved" | "rejected" | "withdrawn" };

export type CredentialApplicationsQueueProps = {
  applications: CredentialApplication[];
  authority: { approveApplication: DirectAuthorityStatus };
  chainId: number;
  execute: (call: ApproveCall) => Promise<{ txHash: string }>;
  proposal?: { available: boolean; href: string; prepare: (call: ApproveCall, summary: string) => boolean };
};

type Feedback =
  | { kind: "sending" }
  | { kind: "confirmed"; txHash: string }
  | { kind: "proposal"; href: string }
  | { kind: "error"; message: string }
  | null;

export function CredentialApplicationsQueue({ applications, authority, chainId, execute, proposal }: CredentialApplicationsQueueProps) {
  const t = getApplicationsI18n();
  const [feedback, setFeedback] = useState<Feedback>(null);
  const pending = applications.filter((a) => a.status === "pending");
  const governance = proposal?.available === true;
  const direct = authority.approveApplication === "verified";
  const can = direct || (governance && authority.approveApplication !== "unknown");
  const blockedText = can ? null : t.authority[authority.approveApplication === "verified" ? "unknown" : authority.approveApplication];
  const busy = feedback?.kind === "sending";

  const approve = async (appId: string) => {
    const call = buildApproveCredentialCall(appId);
    if (!direct) {
      const saved = governance && proposal?.prepare(call, `Approve credential application #${appId}.`);
      setFeedback(saved && proposal ? { kind: "proposal", href: proposal.href } : { kind: "error", message: t.proposalFailed });
      return;
    }
    setFeedback({ kind: "sending" });
    try {
      const { txHash } = await execute(call);
      setFeedback({ kind: "confirmed", txHash });
    } catch (err) {
      setFeedback({ kind: "error", message: explainCredentialRevert(err) });
    }
  };

  return (
    <section className="card space-y-3" aria-label="credential-applications-queue">
      <h2 className="text-xl font-semibold text-primary">{t.queueTitle}</h2>
      {pending.length === 0 ? <p className="text-sm text-muted-foreground">{t.queueEmpty}</p> : null}
      <ul className="divide-y divide-border">
        {pending.map((app) => (
          <li key={app.appId} data-testid={`credential-application-${app.appId}`} className="flex items-center justify-between gap-2 py-2 text-sm">
            <span>
              #{app.appId} · {courseLabel(app.courseId)} · <span className="font-mono text-xs">{shortAddress(app.applicant)}</span>
            </span>
            <button type="button" className="btn-outline text-xs" disabled={busy || !can} onClick={() => void approve(app.appId)}>
              {direct || !governance ? t.approve : t.createProposal}
            </button>
          </li>
        ))}
      </ul>
      {blockedText ? <p className="text-xs text-muted-foreground">{blockedText}</p> : null}
      {feedback?.kind === "sending" ? <p className="text-sm text-muted-foreground">{t.sending}</p> : null}
      {feedback?.kind === "error" ? <p role="alert" className="text-sm text-red-700">{feedback.message}</p> : null}
      {feedback?.kind === "proposal" ? (
        <p role="status" className="text-sm text-emerald-700">
          {t.proposalReady} <a className="underline" href={feedback.href}>{t.openProposalBuilder}</a>
        </p>
      ) : null}
      {feedback?.kind === "confirmed" ? (
        <p role="status" className="text-sm text-emerald-700">
          {t.confirmed}{" "}
          <a className="underline" href={txExplorerUrl(chainId, feedback.txHash)} target="_blank" rel="noreferrer">{t.viewTx}</a>
        </p>
      ) : null}
    </section>
  );
}
