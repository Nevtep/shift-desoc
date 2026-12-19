"use client";

import { useState } from "react";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import type { Address } from "viem";

import { useApiQuery } from "../../hooks/useApiQuery";
import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "../../hooks/useCommunityModules";
import { useAppealChainState } from "../../hooks/useEngagementChainState";
import {
  appealDetailPath,
  classifyAppealActionError,
  closeWithoutPanelState,
  didDrawAppealPanel,
  evaluateAppealPhase,
  mergeAppealPanel,
  parseAppealDetail,
  type AppealActionErrorKind,
  type AppealDecision
} from "../../lib/engagements/appeal-panel";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { shortAddress } from "../../lib/verifiers/roster";
import { normalizeEngagementStatus } from "../../lib/engagements/engagement-status";
import { Button } from "../ui/button";

type Props = {
  communityId: number;
  appeal: { appealId: number; status: string };
};

type Notice = { kind: "ok" | "info"; text: string; txHash?: string };

/**
 * Appeal panel lifecycle (SHI-309): draw the panel (`selectAppealJurors`), assigned jurors vote
 * (`voteAppeal`), anyone resolves an expired appeal or closes one whose panel was not drawn within 7 days
 * (`resolveExpiredAppeal`). Deadline, jurors and seed
 * come from the chain (`getAppeal` + the public `appeals` getter); the indexer only supplies recorded
 * votes. Every write is simulated first. None of these calls needs authority, so no proposal path.
 */
export function AppealPanel({ communityId, appeal }: Props) {
  const t = getEngagementsUiI18n().appealPanel;
  const chainId = useChainId();
  const { status: accountStatus, address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: true });
  const [busy, setBusy] = useState<"draw" | "vote" | "resolve" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  // Keyed by wallet + appeal: the marker belongs to the juror that voted, not to the mounted panel.
  const [votedKey, setVotedKey] = useState<string | null>(null);

  const indexedStatus = normalizeEngagementStatus(appeal.status);
  const isIndexedResolved = indexedStatus === "APPROVED" || indexedStatus === "REJECTED";
  const { chain, currentBlock, isError: chainFailed, refetch: refetchChain } = useAppealChainState({
    communityId,
    appealId: appeal.appealId,
    enabled: !isIndexedResolved
  });

  const detail = useApiQuery<unknown>(["appeal-detail", communityId, appeal.appealId], appealDetailPath(communityId, appeal.appealId), {
    staleTime: 10_000,
    retry: false
  });
  const parsed = parseAppealDetail(detail.data);
  const indexerUnavailable = detail.isError;

  const phase = evaluateAppealPhase({
    indexedStatus: appeal.status,
    chain,
    nowMs: Date.now(),
    currentBlock
  });

  const closeWithoutPanel =
    phase.phase === "needs-draw" && chain ? closeWithoutPanelState(chain.createdAt, Date.now()) : null;

  const panel = mergeAppealPanel(chain?.jurors ?? null, parsed?.jurors ?? []);
  const isConnected = accountStatus === "connected";
  const me = address?.toLowerCase();
  const myRow = me ? panel.find((row) => row.juror.toLowerCase() === me) : undefined;
  const assignedToMe = Boolean(me && chain?.jurors.some((j) => j.toLowerCase() === me));
  const voteKey = me ? `${me}:${appeal.appealId}` : null;
  const alreadyVoted = (voteKey !== null && votedKey === voteKey) || myRow?.decision === "APPROVE" || myRow?.decision === "REJECT";

  async function run(kind: "draw" | "vote" | "resolve", functionName: string, args: readonly unknown[]) {
    setError(null);
    setNotice(null);
    if (!modules?.engagementsManager) {
      setError(getEngagementsUiI18n().shared.engagementsModuleMissing);
      return;
    }
    if (!publicClient || !address) {
      setError(t.connectWallet);
      return;
    }
    const request = {
      address: modules.engagementsManager,
      abi: COMMUNITY_MODULE_ABIS.engagements,
      functionName,
      args
    } as never;
    setBusy(kind);
    try {
      // Simulate first so a revert is shown as a readable reason instead of a failed transaction.
      await publicClient.simulateContract({ ...(request as object), account: address as Address } as never);
      const hash = await writeContractAsync(request);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(t.reverted);
      if (kind === "draw") {
        // selectAppealJurors re-arms silently (no event) when the seed is older than the blockhash window.
        const drawn = didDrawAppealPanel(receipt.logs, appeal.appealId);
        if (drawn) {
          setNotice({ kind: "ok", text: t.drawn, txHash: hash });
        } else {
          setNotice({ kind: "info", text: t.rearmed((receipt.blockNumber + 2n).toString()) });
        }
      } else if (kind === "vote") {
        setVotedKey(`${address.toLowerCase()}:${appeal.appealId}`);
        setNotice({ kind: "ok", text: t.voted, txHash: hash });
      } else {
        setNotice({ kind: "ok", text: t.resolved, txHash: hash });
      }
      await Promise.all([refetchChain(), detail.refetch()]);
    } catch (err) {
      const classified = classifyAppealActionError(err);
      setError(errorText(classified.kind, classified.message, t.errors));
    } finally {
      setBusy(null);
    }
  }

  const header = <h4 className="text-sm font-semibold">{t.panelHeading}</h4>;
  const feedback = (
    <>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className={notice.kind === "ok" ? "text-xs text-emerald-600" : "text-xs text-amber-600"}>
          {notice.text}
          {notice.txHash ? (
            <>
              {" "}
              {t.transaction}:{" "}
              <a className="underline" href={txExplorerUrl(chainId, notice.txHash)} target="_blank" rel="noreferrer">
                {notice.txHash}
              </a>
            </>
          ) : null}
        </p>
      ) : null}
    </>
  );

  const outcomeBanner =
    phase.phase === "resolved" ? (
      <p role="status" className="rounded border border-border p-2 text-sm font-medium">
        {phase.outcome === "APPROVED" ? t.outcomeApproved : phase.outcome === "REJECTED" ? t.outcomeRejected : t.outcomeUnknown}
      </p>
    ) : null;

  return (
    <div className="mt-3 space-y-2 border-t border-border pt-3" aria-label={`appeal-panel-${appeal.appealId}`}>
      {outcomeBanner}

      {phase.phase === "loading" ? (
        <p role="status" className="text-xs text-muted-foreground">
          {chainFailed ? t.chainUnavailable : t.loadingChain}
        </p>
      ) : null}

      {phase.phase === "needs-draw" ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{t.drawDescription}</p>
          <div className="flex flex-wrap items-center gap-3">
            <Button
 type="button"

 disabled={!isConnected || phase.readiness.state !== "ready" || busy !== null}
 onClick={() => void run("draw", "selectAppealJurors", [BigInt(appeal.appealId)])}
 >
              {busy === "draw" ? t.drawing : t.draw}
            </Button>
            {!isConnected ? (
              <span role="status" className="text-xs text-muted-foreground">
                {t.connectWallet}
              </span>
            ) : phase.readiness.state === "waiting" ? (
              <span role="status" className="text-xs text-muted-foreground">
                {t.seedWait(phase.readiness.blocksLeft)}
              </span>
            ) : phase.readiness.state === "unknown" ? (
              <span role="status" className="text-xs text-muted-foreground">
                {t.seedUnknown}
              </span>
            ) : null}
          </div>
          {closeWithoutPanel?.closable ? (
            <>
              <p className="text-xs text-muted-foreground">{t.closeWithoutPanelDescription}</p>
              <Button
                type="button"
                disabled={!isConnected || busy !== null}
                onClick={() => void run("resolve", "resolveExpiredAppeal", [BigInt(appeal.appealId)])}
              >
                {busy === "resolve" ? t.resolving : t.closeWithoutPanel}
              </Button>
            </>
          ) : closeWithoutPanel ? (
            <p className="text-xs text-muted-foreground">{t.closableFrom(closeWithoutPanel.from.toLocaleString())}</p>
          ) : null}
        </div>
      ) : null}

      {panel.length > 0 ? (
        <div className="space-y-2">
          {header}
          {indexerUnavailable ? (
            <p role="status" className="text-xs text-amber-600">
              {t.indexerUnavailable}
            </p>
          ) : null}
          <table className="w-full text-left text-sm" aria-label={t.panelHeading}>
            <thead className="text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="py-1">
                  {t.juror}
                </th>
                <th scope="col">{t.decision}</th>
              </tr>
            </thead>
            <tbody>
              {panel.map((row) => (
                <tr key={row.juror} className="border-t border-border">
                  <td className="py-1 font-mono text-xs" title={row.juror}>
                    {shortAddress(row.juror)}
                  </td>
                  <td className="py-1 text-muted-foreground">
                    {decisionLabel(row.decision, indexerUnavailable || detail.isLoading, phase.phase === "resolved", t.decisions)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {parsed?.approvalsCount != null && parsed.rejectionsCount != null ? (
            <p className="text-xs text-muted-foreground">{t.tally(parsed.approvalsCount, parsed.rejectionsCount)}</p>
          ) : null}
        </div>
      ) : null}

      {phase.phase === "voting" && chain ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{t.deadline(chain.deadline.toLocaleString())}</p>
          {assignedToMe && !alreadyVoted ? (
            <div className="space-y-1">
              <p className="text-sm font-medium">{t.yourVote}</p>
              <div className="flex flex-wrap items-center gap-3">
                <Button
 type="button"

 disabled={busy !== null}
 onClick={() => void run("vote", "voteAppeal", [BigInt(appeal.appealId), true])}
 >
                  {busy === "vote" ? t.voting : t.voteApprove}
                </Button>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={busy !== null}
                  onClick={() => void run("vote", "voteAppeal", [BigInt(appeal.appealId), false])}
                >
                  {busy === "vote" ? t.voting : t.voteReject}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {phase.phase === "expired" && chain ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{t.deadlinePassed(chain.deadline.toLocaleString())}</p>
          <p className="text-xs text-muted-foreground">{t.resolveDescription}</p>
          <div className="flex flex-wrap items-center gap-3">
            <Button
 type="button"

 disabled={!isConnected || busy !== null}
 onClick={() => void run("resolve", "resolveExpiredAppeal", [BigInt(appeal.appealId)])}
 >
              {busy === "resolve" ? t.resolving : t.resolve}
            </Button>
            {!isConnected ? (
              <span role="status" className="text-xs text-muted-foreground">
                {t.connectWallet}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {feedback}
    </div>
  );
}

function decisionLabel(
  decision: AppealDecision | null,
  indexerUnknown: boolean,
  resolved: boolean,
  labels: ReturnType<typeof getEngagementsUiI18n>["appealPanel"]["decisions"]
): string {
  if (decision) return labels[decision];
  if (indexerUnknown) return labels.unknown;
  return resolved ? labels.NO_VOTE : labels.pending;
}

function errorText(
  kind: AppealActionErrorKind,
  fallback: string,
  errors: ReturnType<typeof getEngagementsUiI18n>["appealPanel"]["errors"]
): string {
  switch (kind) {
    case "not-assigned":
      return errors.notAssigned;
    case "already-voted":
      return errors.alreadyVoted;
    case "deadline-not-reached":
      return errors.deadlineNotReached;
    case "deadline-passed":
      return errors.deadlinePassed;
    case "not-drawn":
      return errors.notDrawn;
    case "already-resolved":
      return errors.alreadyResolved;
    case "invalid-appeal":
      return errors.invalidAppeal;
    case "seed-not-reached":
      return errors.seedNotReached;
    case "insufficient-jurors":
      return errors.insufficientJurors;
    case "already-drawn":
      return errors.alreadyDrawn;
    case "cancelled":
      return errors.cancelled;
    default:
      return fallback;
  }
}
