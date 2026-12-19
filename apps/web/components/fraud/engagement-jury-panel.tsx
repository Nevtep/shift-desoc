"use client";

import { useState } from "react";

import { FraudReportList } from "./fraud-report-list";
import { buildFraudCall, describeFraudCall, explainFraudRevert, type FraudCall, type FraudReportDto, type JurorDto, type JurySelectionDto } from "../../lib/fraud/fraud";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { getFraudI18n } from "../../lib/i18n-fraud";
import { shortAddress } from "../../lib/verifiers/roster";
import { Button } from "../ui/button";

type DirectAuthorityStatus = "unknown" | "verified" | "delayed" | "unauthorized" | "unavailable";

export type EngagementJuryPanelProps = {
  engagementId: number;
  selection: JurySelectionDto | null;
  jurors: JurorDto[];
  reports: FraudReportDto[];
  authority: { reportFraud: DirectAuthorityStatus };
  chainId: number;
  execute: (call: FraudCall) => Promise<{ txHash: string }>;
  proposal?: { available: boolean; href: string; prepare: (call: FraudCall, summary: string) => boolean };
};

type Feedback =
  | { kind: "sending" }
  | { kind: "confirmed"; txHash: string }
  | { kind: "proposal"; href: string }
  | { kind: "error"; message: string }
  | null;

export function EngagementJuryPanel({ engagementId, selection, jurors, reports, authority, chainId, execute, proposal }: EngagementJuryPanelProps) {
  const t = getFraudI18n();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [cid, setCid] = useState("");
  const [feedback, setFeedback] = useState<Feedback>(null);

  const governance = proposal?.available === true;
  const direct = authority.reportFraud === "verified";
  const can = direct || (governance && authority.reportFraud !== "unknown");
  const blockedText = can ? null : t.authority[authority.reportFraud === "verified" ? "unknown" : authority.reportFraud];
  const busy = feedback?.kind === "sending";

  const toggle = (juror: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(juror)) next.delete(juror);
      else next.add(juror);
      return next;
    });

  const submit = async () => {
    let call: FraudCall;
    try {
      call = buildFraudCall({ engagementId: BigInt(engagementId), offenders: [...chosen], evidenceCid: cid });
    } catch (err) {
      setFeedback({ kind: "error", message: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (!direct) {
      const saved = governance && proposal?.prepare(call, describeFraudCall(call));
      setFeedback(saved && proposal ? { kind: "proposal", href: proposal.href } : { kind: "error", message: t.proposalFailed });
      return;
    }
    setFeedback({ kind: "sending" });
    try {
      const { txHash } = await execute(call);
      setFeedback({ kind: "confirmed", txHash });
    } catch (err) {
      setFeedback({ kind: "error", message: explainFraudRevert(err) });
    }
  };

  return (
    <section className="space-y-4" aria-label="engagement-jury-panel">
      <div className="space-y-1">
        <h2 className="text-lg font-medium">{t.juryTitle}</h2>
        {selection ? (
          <p className="text-sm text-muted-foreground">
            {t.selectionBlock} {selection.selectedAtBlock} · {t.selectionSeed} {selection.seed} ·{" "}
            {selection.weighted ? t.weighted : t.unweighted} · {selection.jurorCount} {t.jurors} · {t.totalPower} {selection.totalPower}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{t.noSelection}</p>
        )}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">{t.reportsTitle}</h3>
        <FraudReportList reports={reports} empty={t.noReports} />
      </div>

      {selection ? (
        <div className="card space-y-3">
          <h3 className="text-sm font-semibold">{t.reportTitle}</h3>
          <p className="text-xs text-muted-foreground">{t.banHint}</p>
          <fieldset className="space-y-1">
            <legend className="text-sm">{t.offendersLabel}</legend>
            {jurors.map((juror) => (
              <label key={juror.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={chosen.has(juror.juror)} onChange={() => toggle(juror.juror)} />
                <span className="font-mono text-xs" title={juror.juror}>
                  {juror.juror.slice(0, 10)}…{juror.juror.slice(-4)}
                </span>
                <span className="sr-only">{shortAddress(juror.juror)}</span>
              </label>
            ))}
          </fieldset>
          <div>
            <label className="text-sm" htmlFor="fraud-evidence">{t.evidenceLabel}</label>
            <input id="fraud-evidence" className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm" value={cid} onChange={(e) => setCid(e.target.value)} />
          </div>
          <Button type="button" disabled={busy || !can} onClick={() => void submit()}>
            {direct || !governance ? t.report : t.createProposal}
          </Button>
          {blockedText ? <p className="text-xs text-muted-foreground">{blockedText}</p> : null}
        </div>
      ) : null}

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
