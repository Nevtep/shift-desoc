"use client";

import { useState } from "react";

import { useModuleAdminAuthority, useModuleExecutor, useModuleGovernanceProposal } from "../../hooks/useModuleAdmin";
import { buildRevokeCall, canOfferRevoke, describeRevokeCall, explainRevokeRevert, REVOKE_ADMIN_CONFIG, type RevokeCall } from "../../lib/engagements/revoke";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { getRevokeI18n } from "../../lib/i18n-revoke";

type DirectAuthorityStatus = "unknown" | "verified" | "delayed" | "unauthorized" | "unavailable";

export type EngagementRevokePanelProps = {
  engagementId: number;
  status: string | null | undefined;
  authority: { revoke: DirectAuthorityStatus };
  chainId: number;
  execute: (call: RevokeCall) => Promise<{ txHash: string }>;
  proposal?: { available: boolean; href: string; prepare: (call: RevokeCall, summary: string) => boolean };
};

type Feedback =
  | { kind: "sending" }
  | { kind: "confirmed"; txHash: string }
  | { kind: "proposal"; href: string }
  | { kind: "error"; message: string }
  | null;

export function EngagementRevokePanel({ engagementId, status, authority, chainId, execute, proposal }: EngagementRevokePanelProps) {
  const t = getRevokeI18n();
  const [confirming, setConfirming] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  if (!canOfferRevoke(status)) return null;

  const governance = proposal?.available === true;
  const direct = authority.revoke === "verified";
  const can = direct || (governance && authority.revoke !== "unknown");
  const blockedText = can ? null : t.authority[authority.revoke === "verified" ? "unknown" : authority.revoke];
  const busy = feedback?.kind === "sending";

  const run = async () => {
    setConfirming(false);
    const call = buildRevokeCall(engagementId);
    if (!direct) {
      const saved = governance && proposal?.prepare(call, describeRevokeCall(call));
      setFeedback(saved && proposal ? { kind: "proposal", href: proposal.href } : { kind: "error", message: t.proposalFailed });
      return;
    }
    setFeedback({ kind: "sending" });
    try {
      const { txHash } = await execute(call);
      setFeedback({ kind: "confirmed", txHash });
    } catch (err) {
      setFeedback({ kind: "error", message: explainRevokeRevert(err) });
    }
  };

  const onPrimary = () => {
    if (direct) setConfirming(true);
    else void run();
  };

  return (
    <section className="space-y-2" aria-label="engagement-revoke">
      <h2 className="text-lg font-medium">{t.title}</h2>
      <p className="text-xs text-muted-foreground">{t.hint}</p>
      {confirming ? (
        <div className="flex gap-2">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void run()}>{t.confirm}</button>
          <button type="button" className="btn-secondary" onClick={() => setConfirming(false)}>{t.cancel}</button>
        </div>
      ) : (
        <button type="button" className="btn-primary" disabled={busy || !can} onClick={onPrimary}>
          {direct || !governance ? t.revoke : t.createProposal}
        </button>
      )}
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

export function EngagementRevokeContainer({ communityId, engagementId, status }: { communityId: number; engagementId: number; status: string | null | undefined }) {
  const authority = useModuleAdminAuthority(communityId, REVOKE_ADMIN_CONFIG);
  const { execute, chainId } = useModuleExecutor(communityId, REVOKE_ADMIN_CONFIG);
  const proposal = useModuleGovernanceProposal(communityId, REVOKE_ADMIN_CONFIG.targetId);
  if (!canOfferRevoke(status)) return null;
  return <EngagementRevokePanel engagementId={engagementId} status={status} authority={authority} chainId={chainId} execute={execute} proposal={proposal} />;
}
