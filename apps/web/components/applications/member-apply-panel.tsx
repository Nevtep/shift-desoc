"use client";

import { useState } from "react";

import { buildApplyCall, explainApplyRevert, myApplications, type ApplicationKind, type ApplicationRow, type ApplyCall } from "../../lib/applications/applications";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { getApplicationsI18n } from "../../lib/i18n-applications";
import { Button } from "../ui/button";

export type ApplyOption = { id: string; label: string; active: boolean };

export type MemberApplyPanelProps = {
  kind: ApplicationKind;
  options: ApplyOption[];
  applications: ApplicationRow[];
  wallet: string | undefined;
  chainId: number;
  execute: (call: ApplyCall) => Promise<{ txHash: string }>;
};

type Feedback = { kind: "sending" } | { kind: "confirmed"; txHash: string } | { kind: "error"; message: string } | null;

export function MemberApplyPanel({ kind, options, applications, wallet, chainId, execute }: MemberApplyPanelProps) {
  const t = getApplicationsI18n();
  const open = options.filter((o) => o.active);
  const [optionId, setOptionId] = useState<string>("");
  const [evidence, setEvidence] = useState("");
  const [feedback, setFeedback] = useState<Feedback>(null);
  const labelOf = (id: string) => options.find((o) => o.id.toLowerCase() === id.toLowerCase())?.label ?? id;
  const mine = myApplications(applications, wallet);
  const selected = optionId || open[0]?.id || "";
  const busy = feedback?.kind === "sending";

  const submit = async () => {
    setFeedback({ kind: "sending" });
    try {
      const { txHash } = await execute(buildApplyCall(kind, { optionId: selected, evidence }));
      setFeedback({ kind: "confirmed", txHash });
      setEvidence("");
    } catch (err) {
      setFeedback({ kind: "error", message: explainApplyRevert(err) });
    }
  };

  return (
    <section className="card space-y-3" aria-label={`apply-${kind}`}>
      <h2 className="text-xl font-semibold text-primary">{t.applyTitle}</h2>
      {open.length === 0 ? <p className="text-sm text-muted-foreground">{t.nothingOpen}</p> : null}
      <div>
        <label className="text-sm" htmlFor={`apply-option-${kind}`}>{t.option}</label>
        <select id={`apply-option-${kind}`} className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm" value={selected} onChange={(e) => setOptionId(e.target.value)}>
          {open.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
      </div>
      <div>
        <label className="text-sm" htmlFor={`apply-evidence-${kind}`}>{t.evidence}</label>
        <input id={`apply-evidence-${kind}`} className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm" aria-invalid={feedback?.kind === "error" ? true : undefined} aria-describedby={feedback?.kind === "error" ? `apply-error-${kind}` : undefined} value={evidence} onChange={(e) => setEvidence(e.target.value)} />
      </div>
      <Button type="button" disabled={busy || !wallet || open.length === 0} onClick={() => void submit()}>{t.apply}</Button>
      {!wallet ? <p className="text-xs text-muted-foreground">{t.connect}</p> : null}
      {feedback?.kind === "sending" ? <p role="status" className="text-sm text-muted-foreground">{t.sending}</p> : null}
      {feedback?.kind === "error" ? <p id={`apply-error-${kind}`} role="alert" className="text-sm text-red-700">{feedback.message}</p> : null}
      {feedback?.kind === "confirmed" ? (
        <p role="status" className="text-sm text-emerald-700">
          {t.confirmed}{" "}
          <a className="underline" href={txExplorerUrl(chainId, feedback.txHash)} target="_blank" rel="noreferrer">{t.viewTx}</a>
        </p>
      ) : null}

      <h3 className="pt-2 text-sm font-semibold">{t.myTitle}</h3>
      {mine.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t.myEmpty}</p>
      ) : (
        <ul data-testid="my-applications" className="divide-y divide-border">
          {mine.map((app) => (
            <li key={app.appId} className="py-2 text-sm">
              #{app.appId} · {labelOf(app.optionId)} · {t.status[app.status]}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
