"use client";

import { useState } from "react";
import { formatUnits } from "viem";

import {
  CLOSE_OUTCOMES,
  buildPositionCall,
  describePositionCall,
  explainPositionRevert,
  roleTypeLabel,
  type CloseOutcome,
  type PositionAdminAction,
  type PositionApplicationDto,
  type PositionDto,
  type PositionManagerCall,
  type PositionTypeDto
} from "../../lib/positions/positions";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { getPositionsI18n } from "../../lib/i18n-positions";
import { shortAddress } from "../../lib/verifiers/roster";
import { Input } from "../ui/input";
import { Select } from "../ui/select";
import { Button } from "../ui/button";

export type DirectAuthorityStatus = "unknown" | "verified" | "delayed" | "unauthorized" | "unavailable";

export type PositionsAuthority = Record<
  "definePositionType" | "approveApplication" | "closePosition",
  DirectAuthorityStatus
>;

export type PositionsAdminPanelProps = {
  types: PositionTypeDto[];
  applications: PositionApplicationDto[];
  positions: PositionDto[];
  authority: PositionsAuthority;
  chainId: number;
  execute: (call: PositionManagerCall) => Promise<{ txHash: string }>;
  /** Governance path for wallets that cannot call directly (stores the call as a proposal draft). */
  proposal?: {
    available: boolean;
    href: string;
    prepare: (call: PositionManagerCall, summary: string) => boolean;
  };
};

type Feedback =
  | { kind: "sending" }
  | { kind: "confirmed"; txHash: string }
  | { kind: "proposal"; href: string }
  | { kind: "error"; message: string }
  | null;

const input = "h-10 w-full rounded-xl border border-border bg-background px-3 text-sm";

export function PositionsAdminPanel({ types, applications, positions, authority, chainId, execute, proposal }: PositionsAdminPanelProps) {
  const t = getPositionsI18n();
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [name, setName] = useState("");
  const [points, setPoints] = useState("10");
  const [grant, setGrant] = useState("0");
  const [activeOnCreate, setActiveOnCreate] = useState(true);
  const [metadata, setMetadata] = useState("");
  const [outcome, setOutcome] = useState<CloseOutcome>("SUCCESS");
  const [evidence, setEvidence] = useState("");

  const governance = proposal?.available === true;
  const direct = (fn: keyof PositionsAuthority) => authority[fn] === "verified";
  const can = (fn: keyof PositionsAuthority) => direct(fn) || (governance && authority[fn] !== "unknown");
  const blocked = (fn: keyof PositionsAuthority) => (can(fn) ? null : t.authority[direct(fn) ? "unknown" : (authority[fn] as Exclude<DirectAuthorityStatus, "verified">)]);
  const busy = feedback?.kind === "sending";

  const run = async (action: PositionAdminAction) => {
    let call: PositionManagerCall;
    try {
      call = buildPositionCall(action);
    } catch (err) {
      setFeedback({ kind: "error", message: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (authority[call.functionName] !== "verified") {
      const saved = governance && proposal?.prepare(call, describePositionCall(call));
      setFeedback(saved && proposal ? { kind: "proposal", href: proposal.href } : { kind: "error", message: t.proposalFailed });
      return;
    }
    setFeedback({ kind: "sending" });
    try {
      const { txHash } = await execute(call);
      setFeedback({ kind: "confirmed", txHash });
    } catch (err) {
      setFeedback({ kind: "error", message: explainPositionRevert(err) });
    }
  };

  const hint = (fn: keyof PositionsAuthority) => {
    const text = blocked(fn);
    return text ? <p className="text-xs text-muted-foreground">{text}</p> : null;
  };

  return (
    <section className="space-y-8" aria-label="positions-admin-panel">
      <div className="card space-y-3">
        <h2 className="text-xl font-semibold text-primary">{t.typesTitle}</h2>
        {types.length === 0 ? <p className="text-sm text-muted-foreground">{t.typesEmpty}</p> : null}
        {types.length > 0 ? (
          <table className="w-full text-left text-sm">
            <thead>
              <tr><th>{t.colType}</th><th>{t.colPoints}</th><th>{t.colGrant}</th><th>{t.colStatus}</th><th /></tr>
            </thead>
            <tbody>
              {types.map((type) => (
                <tr key={type.roleTypeId} data-testid={`type-${type.roleTypeId}`}>
                  <td>{roleTypeLabel(type.roleTypeId)}</td>
                  <td>{type.points}</td>
                  <td>
                    {formatUnits(BigInt(type.membershipGrant ?? "0"), 18)}
                  </td>
                  <td>{type.active ? t.active : t.inactive}</td>
                  <td>
                    <button
                      type="button"
                      className="btn-outline text-xs"
                      disabled={busy || !can("definePositionType")}
                      onClick={() => void run({ kind: "define", label: roleTypeLabel(type.roleTypeId), points: type.points, active: !type.active, grant: formatUnits(BigInt(type.membershipGrant ?? "0"), 18) })}
                    >
                      {type.active ? t.deactivate : t.activate}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}

        <h3 className="pt-2 text-sm font-semibold">{t.defineTitle}</h3>
        <div className="grid gap-2 md:grid-cols-4">
          <div>
            <label className="text-sm" htmlFor="position-name">{t.nameLabel}</label>
            <Input id="position-name" className={input} value={name} onChange={(e) => setName(e.target.value)} />
            <p className="text-xs text-muted-foreground">{t.nameHint}</p>
          </div>
          <div>
            <label className="text-sm" htmlFor="position-points">{t.pointsLabel}</label>
            <Input id="position-points" className={input} value={points} onChange={(e) => setPoints(e.target.value)} inputMode="numeric" />
          </div>
          <div>
            <label className="text-sm" htmlFor="position-grant">{t.colGrant}</label>
            <Input id="position-grant" className={input} value={grant} onChange={(e) => setGrant(e.target.value)} inputMode="decimal" />
            <p className="text-xs text-muted-foreground">{t.grantHint}</p>
          </div>
          <label className="flex items-end gap-2 pb-2 text-sm">
            <input type="checkbox" checked={activeOnCreate} onChange={(e) => setActiveOnCreate(e.target.checked)} />
            {t.activeLabel}
          </label>
        </div>
        <Button
 type="button"

 disabled={busy || !can("definePositionType")}
 onClick={() => void run({ kind: "define", label: name, points: Number(points), active: activeOnCreate, grant })}
 >
          {t.define}
        </Button>
        {hint("definePositionType")}
      </div>

      <div className="card space-y-3">
        <h2 className="text-xl font-semibold text-primary">{t.applicationsTitle}</h2>
        {applications.length === 0 ? <p className="text-sm text-muted-foreground">{t.applicationsEmpty}</p> : null}
        <div>
          <label className="text-sm" htmlFor="assign-metadata">{t.metadataLabel}</label>
          <Input id="assign-metadata" className={input} value={metadata} onChange={(e) => setMetadata(e.target.value)} />
        </div>
        <ul className="divide-y divide-border">
          {applications.map((app) => (
            <li key={app.id} data-testid={`application-${app.appId}`} className="flex items-center justify-between gap-2 py-2 text-sm">
              <span>
                #{app.appId} · {roleTypeLabel(app.roleTypeId)} · <span className="font-mono text-xs">{shortAddress(app.applicant)}</span>
              </span>
              <button
                type="button"
                className="btn-outline text-xs"
                disabled={busy || !can("approveApplication")}
                onClick={() => void run({ kind: "approve", appId: BigInt(app.appId), metadata })}
              >
                {t.approve}
              </button>
            </li>
          ))}
        </ul>
        {hint("approveApplication")}
      </div>

      <div className="card space-y-3">
        <h2 className="text-xl font-semibold text-primary">{t.positionsTitle}</h2>
        {positions.length === 0 ? <p className="text-sm text-muted-foreground">{t.positionsEmpty}</p> : null}
        <div className="grid gap-2 md:grid-cols-2">
          <div>
            <label className="text-sm" htmlFor="close-outcome">{t.outcomeLabel}</label>
            <Select id="close-outcome" className={input} value={outcome} onChange={(e) => setOutcome(e.target.value as CloseOutcome)}>
              {CLOSE_OUTCOMES.map((o) => (
                <option key={o} value={o}>{t.outcome[o]}</option>
              ))}
            </Select>
          </div>
          <div>
            <label className="text-sm" htmlFor="close-evidence">{t.evidenceLabel}</label>
            <Input id="close-evidence" className={input} value={evidence} onChange={(e) => setEvidence(e.target.value)} />
          </div>
        </div>
        <ul className="divide-y divide-border">
          {positions.map((position) => (
            <li key={position.id} data-testid={`position-${position.positionTokenId}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div className="space-y-0.5">
                <p>
                  <span className="font-semibold">{position.roleTypeId ? roleTypeLabel(position.roleTypeId) : `#${position.appId}`}</span>{" "}
                  <span className="font-mono text-xs">{shortAddress(position.holder)}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {t.positionSbt} #{position.positionTokenId} · {position.status === "assigned" ? t.assigned : t.closed}
                  {position.outcome ? ` · ${position.outcome}` : ""}
                  {position.roleTokenId ? ` · ${t.roleSbt} #${position.roleTokenId}` : ""}
                </p>
              </div>
              {position.status === "assigned" ? (
                <button
                  type="button"
                  className="btn-outline text-xs"
                  disabled={busy || !can("closePosition")}
                  onClick={() => void run({ kind: "close", positionTokenId: BigInt(position.positionTokenId), outcome, evidence })}
                >
                  {t.closePosition}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {hint("closePosition")}
      </div>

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
