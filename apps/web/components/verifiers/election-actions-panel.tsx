"use client";

import { useState } from "react";
import { useAccount } from "wagmi";

import { useModuleAdminAuthority, useModuleExecutor, useModuleGovernanceProposal } from "../../hooks/useModuleAdmin";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import {
  ELECTION_ACTION_CONFIG,
  ELECTION_ADMIN_CONFIG,
  buildElectionActionCall,
  describeElectionCall,
  explainElectionRevert,
  type ElectionAction,
  type ElectionCall,
  type ElectionDto
} from "../../lib/verifiers/election-actions";
import { getElectionActionsI18n } from "../../lib/i18n-election-actions";

type DirectAuthorityStatus = "unknown" | "verified" | "delayed" | "unauthorized" | "unavailable";

export type ElectionActionsPanelProps = {
  elections: ElectionDto[];
  wallet?: string;
  authority: { createElection: DirectAuthorityStatus };
  chainId: number;
  execute: (call: ElectionCall) => Promise<{ txHash: string }>;
  proposal?: { available: boolean; href: string; prepare: (call: ElectionCall, summary: string) => boolean };
};

type Feedback =
  | { kind: "sending" }
  | { kind: "confirmed"; txHash: string }
  | { kind: "proposal"; href: string }
  | { kind: "error"; message: string }
  | null;

const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

export function ElectionActionsPanel({ elections, wallet, authority, chainId, execute, proposal }: ElectionActionsPanelProps) {
  const t = getElectionActionsI18n();
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [create, setCreate] = useState({ seats: "3", applyHours: "72", voteHours: "72", termDays: "90", metadataCid: "" });
  const [platformCids, setPlatformCids] = useState<Record<string, string>>({});

  const busy = feedback?.kind === "sending";
  const governance = proposal?.available === true;
  const direct = authority.createElection === "verified";
  const canCreate = direct || (governance && authority.createElection !== "unknown");
  const blockedText = canCreate ? null : t.authority[authority.createElection === "verified" ? "unknown" : authority.createElection];

  const send = async (action: ElectionAction, viaProposal = false) => {
    try {
      const call = buildElectionActionCall(action);
      if (viaProposal) {
        const saved = proposal?.prepare(call, describeElectionCall(call));
        setFeedback(saved && proposal ? { kind: "proposal", href: proposal.href } : { kind: "error", message: t.proposalFailed });
        return;
      }
      setFeedback({ kind: "sending" });
      const { txHash } = await execute(call);
      setFeedback({ kind: "confirmed", txHash });
    } catch (err) {
      setFeedback({ kind: "error", message: explainElectionRevert(err) });
    }
  };

  const createAction = (): ElectionAction => ({
    kind: "create",
    seats: Number(create.seats),
    applyHours: Number(create.applyHours),
    voteHours: Number(create.voteHours),
    termDays: Number(create.termDays),
    metadataCid: create.metadataCid
  });

  const field = (key: keyof typeof create, label: string, type: "text" | "number" = "number") => (
    <label className="block text-sm">
      {label}
      <input className="input mt-1 w-full" type={type} value={create[key]} onChange={(e) => setCreate({ ...create, [key]: e.target.value })} />
    </label>
  );

  return (
    <div className="space-y-4">
      <section className="card space-y-3" aria-label="election-create">
        <h2 className="text-xl font-semibold text-primary">{t.createTitle}</h2>
        <p className="text-xs text-muted-foreground">{t.createHint}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {field("seats", t.seats)}
          {field("applyHours", t.applyHours)}
          {field("voteHours", t.voteHours)}
          {field("termDays", t.termDays)}
          {field("metadataCid", t.rulesCid, "text")}
        </div>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || !canCreate}
          onClick={() => void send(createAction(), !direct && governance)}
        >
          {direct || !governance ? t.openElection : t.createProposal}
        </button>
        {blockedText ? <p className="text-xs text-muted-foreground">{blockedText}</p> : null}
      </section>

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

      <section className="card space-y-3" aria-label="election-list">
        <h2 className="text-xl font-semibold text-primary">{t.electionsTitle}</h2>
        {!wallet ? <p className="text-xs text-muted-foreground">{t.connectWallet}</p> : null}
        {elections.length === 0 ? <p className="text-sm text-muted-foreground">{t.empty}</p> : null}
        <ul className="space-y-3">
          {elections.map((e) => (
            <li key={e.electionId} data-testid={`election-${e.electionId}`} className="space-y-2 rounded border border-border p-3 text-sm">
              <p className="font-medium">
                {t.election} #{e.electionId} · {t.phase[e.phase]}
              </p>
              <p className="text-xs text-muted-foreground">
                {e.seats} {t.seatsLabel} · {e.voterCount} {t.voters} · {e.metadataCid}
              </p>

              {e.phase === "applying" ? (
                <div className="flex flex-wrap items-end gap-2">
                  <label className="text-sm">
                    {t.platformCid}
                    <input
                      className="input mt-1 block"
                      value={platformCids[e.electionId] ?? ""}
                      onChange={(ev) => setPlatformCids({ ...platformCids, [e.electionId]: ev.target.value })}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy || !wallet}
                    onClick={() => void send({ kind: "apply", electionId: e.electionId, platformCid: platformCids[e.electionId] ?? "" })}
                  >
                    {t.apply}
                  </button>
                </div>
              ) : null}

              {e.phase === "voting" ? <p className="text-xs text-muted-foreground">{t.delegateNote}</p> : null}

              <h3 className="text-xs font-semibold uppercase text-muted-foreground">{t.candidates}</h3>
              {e.candidates.length === 0 ? <p className="text-xs text-muted-foreground">{t.noCandidates}</p> : null}
              <ul className="divide-y divide-border">
                {e.candidates.map((c) => (
                  <li key={c.candidate} className="flex flex-wrap items-center justify-between gap-2 py-1">
                    <span>
                      <code>{short(c.candidate)}</code> · {c.tally} {t.tally} · {c.platformCid}
                      {c.elected ? <strong> · {t.elected}</strong> : null}
                    </span>
                    {e.phase === "voting" ? (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={busy || !wallet}
                        onClick={() => void send({ kind: "vote", electionId: e.electionId, candidate: c.candidate })}
                      >
                        {t.vote}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>

              {e.phase === "awaiting_finalize" ? (
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">{t.finalizeNote}</p>
                  <button type="button" className="btn-primary" disabled={busy || !wallet} onClick={() => void send({ kind: "finalize", electionId: e.electionId })}>
                    {t.finalize}
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function ElectionActionsContainer({ communityId, elections }: { communityId: number; elections: ElectionDto[] }) {
  const { address } = useAccount();
  const authority = useModuleAdminAuthority(communityId, ELECTION_ADMIN_CONFIG);
  const admin = useModuleExecutor(communityId, ELECTION_ADMIN_CONFIG);
  const actions = useModuleExecutor(communityId, ELECTION_ACTION_CONFIG);
  const proposal = useModuleGovernanceProposal(communityId, ELECTION_ADMIN_CONFIG.targetId);
  const execute = (call: ElectionCall) => (call.functionName === "createElection" ? admin.execute(call as never) : actions.execute(call as never));
  return <ElectionActionsPanel elections={elections} wallet={address} authority={authority} chainId={admin.chainId} execute={execute} proposal={proposal} />;
}
