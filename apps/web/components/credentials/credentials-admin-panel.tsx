"use client";

import { useMemo, useState } from "react";

import {
  buildCredentialCall,
  courseLabel,
  describeCredentialCall,
  explainCredentialRevert,
  type CourseDto,
  type CredentialAdminAction,
  type CredentialDto,
  type CredentialManagerCall
} from "../../lib/credentials/credentials";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { getCredentialsI18n } from "../../lib/i18n-credentials";
import { shortAddress } from "../../lib/verifiers/roster";

export type DirectAuthorityStatus = "unknown" | "verified" | "delayed" | "unauthorized" | "unavailable";

export type CredentialsAuthority = Record<
  "grantCredential" | "revokeCredential" | "defineCourse" | "setCourseActive",
  DirectAuthorityStatus
>;

export type CredentialsAdminPanelProps = {
  courses: CourseDto[];
  credentials: CredentialDto[];
  authority: CredentialsAuthority;
  chainId: number;
  execute: (call: CredentialManagerCall) => Promise<{ txHash: string }>;
  /** Governance path for wallets that cannot call directly (stores the call as a proposal draft). */
  proposal?: {
    available: boolean;
    href: string;
    prepare: (call: CredentialManagerCall, summary: string) => boolean;
  };
};

type Feedback =
  | { kind: "sending" }
  | { kind: "confirmed"; txHash: string }
  | { kind: "proposal"; href: string }
  | { kind: "error"; message: string }
  | null;

export function CredentialsAdminPanel({ courses, credentials, authority, chainId, execute, proposal }: CredentialsAdminPanelProps) {
  const t = getCredentialsI18n();
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [applicant, setApplicant] = useState("");
  const [selectedCourse, setSelectedCourse] = useState("");
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [courseName, setCourseName] = useState("");
  const [courseVerifier, setCourseVerifier] = useState("");
  const [courseActive, setCourseActive] = useState(true);

  const governance = proposal?.available === true;
  const direct = (fn: keyof CredentialsAuthority) => authority[fn] === "verified";
  const can = (fn: keyof CredentialsAuthority) => direct(fn) || (governance && authority[fn] !== "unknown");
  const blocked = (fn: keyof CredentialsAuthority) => (can(fn) ? null : t.authority[authority[fn] === "verified" ? "unknown" : authority[fn]]);
  const busy = feedback?.kind === "sending";

  const courseId = selectedCourse || courses.find((c) => c.active)?.courseId || courses[0]?.courseId || "";
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle ? credentials.filter((c) => c.holder.toLowerCase().includes(needle)) : credentials;
  }, [credentials, filter]);

  const run = async (action: CredentialAdminAction) => {
    let call: CredentialManagerCall;
    try {
      call = buildCredentialCall(action);
    } catch (err) {
      setFeedback({ kind: "error", message: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (authority[call.functionName] !== "verified") {
      const saved = governance && proposal?.prepare(call, describeCredentialCall(call));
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

  const revoke = (credential: CredentialDto) => {
    if (!reason.trim()) {
      setReasonError(t.reasonRequired);
      return;
    }
    setReasonError(null);
    void run({ kind: "revoke", tokenId: BigInt(credential.tokenId), courseId: credential.courseId, reason });
  };

  const hint = (fn: keyof CredentialsAuthority) => {
    const text = blocked(fn);
    return text ? <p className="text-xs text-muted-foreground">{text}</p> : null;
  };

  return (
    <section className="space-y-8" aria-label="credentials-admin-panel">
      <div className="card space-y-3">
        <h2 className="text-xl font-semibold text-primary">{t.coursesTitle}</h2>
        {courses.length === 0 ? <p className="text-sm text-muted-foreground">{t.coursesEmpty}</p> : null}
        {courses.length > 0 ? (
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th>{t.colCourse}</th>
                <th>{t.colVerifier}</th>
                <th>{t.colStatus}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {courses.map((course) => (
                <tr key={course.courseId} data-testid={`course-${course.courseId}`}>
                  <td>{courseLabel(course.courseId)}</td>
                  <td className="font-mono text-xs">{shortAddress(course.verifier)}</td>
                  <td>{course.active ? t.active : t.inactive}</td>
                  <td>
                    <button
                      type="button"
                      className="btn-outline text-xs"
                      disabled={busy || !can("setCourseActive")}
                      onClick={() => void run({ kind: "setActive", courseId: course.courseId, active: !course.active })}
                    >
                      {course.active ? t.deactivate : t.activate}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {hint("setCourseActive")}

        <h3 className="pt-2 text-sm font-semibold">{t.defineTitle}</h3>
        <div className="grid gap-2 md:grid-cols-3">
          <div>
            <label className="text-sm" htmlFor="course-name">{t.courseNameLabel}</label>
            <input id="course-name" aria-describedby="course-name-hint" className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm" value={courseName} onChange={(e) => setCourseName(e.target.value)} />
            <p id="course-name-hint" className="text-xs text-muted-foreground">{t.courseNameHint}</p>
          </div>
          <div>
            <label className="text-sm" htmlFor="course-verifier">{t.courseVerifierLabel}</label>
            <input id="course-verifier" className="h-10 w-full rounded-xl border border-border bg-background px-3 font-mono text-sm" value={courseVerifier} onChange={(e) => setCourseVerifier(e.target.value)} placeholder="0x…" />
          </div>
          <label className="flex items-end gap-2 pb-2 text-sm">
            <input type="checkbox" checked={courseActive} onChange={(e) => setCourseActive(e.target.checked)} />
            {t.courseActiveLabel}
          </label>
        </div>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || !can("defineCourse")}
          onClick={() => void run({ kind: "defineCourse", label: courseName, verifier: courseVerifier, active: courseActive })}
        >
          {t.defineCourse}
        </button>
        {hint("defineCourse")}
      </div>

      <div className="card space-y-3">
        <h2 className="text-xl font-semibold text-primary">{t.issueTitle}</h2>
        <div className="grid gap-2 md:grid-cols-2">
          <div>
            <label className="text-sm" htmlFor="issue-course">{t.courseSelectLabel}</label>
            <select id="issue-course" className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm" value={courseId} onChange={(e) => setSelectedCourse(e.target.value)}>
              {courses.map((c) => (
                <option key={c.courseId} value={c.courseId}>
                  {courseLabel(c.courseId)}
                  {c.active ? "" : ` (${t.inactive})`}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-sm" htmlFor="issue-applicant">{t.applicantLabel}</label>
            <input id="issue-applicant" className="h-10 w-full rounded-xl border border-border bg-background px-3 font-mono text-sm" value={applicant} onChange={(e) => setApplicant(e.target.value)} placeholder="0x…" />
          </div>
        </div>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || !can("grantCredential") || !courseId}
          onClick={() => void run({ kind: "grant", courseId, applicant: applicant.trim() })}
        >
          {t.issue}
        </button>
        {hint("grantCredential")}
      </div>

      <div className="card space-y-3">
        <h2 className="text-xl font-semibold text-primary">{t.recordsTitle}</h2>
        <div className="grid gap-2 md:grid-cols-2">
          <div>
            <label className="text-sm" htmlFor="credential-filter">{t.filterLabel}</label>
            <input id="credential-filter" className="h-10 w-full rounded-xl border border-border bg-background px-3 font-mono text-sm" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="0x…" />
          </div>
          <div>
            <label className="text-sm" htmlFor="revoke-reason">{t.reasonLabel}</label>
            <input id="revoke-reason" aria-invalid={reasonError ? true : undefined} aria-describedby={reasonError ? "revoke-reason-error" : undefined} className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm" value={reason} onChange={(e) => setReason(e.target.value)} />
            {reasonError ? <p id="revoke-reason-error" role="alert" className="text-sm text-red-700">{reasonError}</p> : null}
          </div>
        </div>
        {visible.length === 0 ? <p className="text-sm text-muted-foreground">{t.recordsEmpty}</p> : null}
        <ul className="divide-y divide-border">
          {visible.map((credential) => (
            <li key={credential.id} data-testid={`credential-${credential.tokenId}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div className="space-y-0.5">
                <p>
                  <span className="font-semibold">{courseLabel(credential.courseId)}</span>{" "}
                  <span className="font-mono text-xs">{shortAddress(credential.holder)}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {t.sbtKind} #{credential.tokenId} · {credential.status === "issued" ? t.issued : t.revoked}
                  {credential.revocationReason ? ` · ${t.revokedReason}: ${credential.revocationReason}` : ""}
                </p>
              </div>
              {credential.status === "issued" ? (
                <button type="button" className="btn-outline text-xs" disabled={busy || !can("revokeCredential")} onClick={() => revoke(credential)}>
                  {t.revoke}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {hint("revokeCredential")}
      </div>

      {feedback?.kind === "sending" ? <p className="text-sm text-muted-foreground">{t.sending}</p> : null}
      {feedback?.kind === "error" ? <p role="alert" className="text-sm text-red-700">{feedback.message}</p> : null}
      {feedback?.kind === "proposal" ? (
        <p role="status" className="text-sm text-emerald-700">
          {t.proposalReady}{" "}
          <a className="underline" href={feedback.href}>{t.openProposalBuilder}</a>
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
