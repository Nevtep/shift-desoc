"use client";

import { useState } from "react";
import { useAccount, useChainId, usePublicClient } from "wagmi";
import type { Address } from "viem";

import { useWriteContract } from "../../hooks/useWriteContract";
import { useApiQuery } from "../../hooks/useApiQuery";
import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "../../hooks/useCommunityModules";
import { useAppealChainState } from "../../hooks/useEngagementChainState";
import { getModuleReadI18n } from "../../lib/i18n-module-read";
import {
  appealDetailPath,
  classifyAppealActionError,
  closeWithoutPanelState,
  evaluateAppealPhase,
  mergeAppealPanel,
  parseAppealDetail,
  type AppealActionErrorKind,
  type AppealDecision
} from "../../lib/engagements/appeal-panel";
import { juryWait, requestFrom, timeLeft } from "../../lib/engagements/jury-progress";
import { useNow } from "../../hooks/useNow";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { shortAddress } from "../../lib/verifiers/roster";
import { normalizeEngagementStatus } from "../../lib/engagements/engagement-status";
import { Button } from "../ui/button";
import { JuryWait } from "./jury-wait";
import { moduleMissingText } from "../../lib/community-module-read";

type Props = {
  communityId: number;
  appeal: { appealId: number; status: string };
};

type Notice = { text: string; txHash: string };

/**
 * Appeal panel lifecycle (SHI-309): the panel arrives on its own with the random number requested by the appeal
 * (SHI-348), assigned jurors vote (`voteAppeal`), anyone resolves an expired appeal or closes one that got no panel
 * within 7 days (`resolveExpiredAppeal`). Deadline and jurors come from the chain; the indexer supplies the recorded
 * votes and where the random number is. Every write is simulated first. None of these calls needs authority, so no
 * proposal path.
 */
export function AppealPanel({ communityId, appeal }: Props) {
  const t = getEngagementsUiI18n().appealPanel;
  const juryText = getEngagementsUiI18n().juryStatus;
  const now = useNow();
  const chainId = useChainId();
  const { status: accountStatus, address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: true });
  const { modules } = modulesRead;
  const [busy, setBusy] = useState<"vote" | "resolve" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  // Keyed by wallet + appeal: the marker belongs to the juror that voted, not to the mounted panel.
  const [votedKey, setVotedKey] = useState<string | null>(null);

  const indexedStatus = normalizeEngagementStatus(appeal.status);
  const isIndexedResolved = indexedStatus === "APPROVED" || indexedStatus === "REJECTED";
  const { chain, isError: chainFailed, refetch: refetchChain } = useAppealChainState({
    communityId,
    appealId: appeal.appealId,
    enabled: !isIndexedResolved
  });

  const detail = useApiQuery<unknown>(["appeal-detail", communityId, appeal.appealId], appealDetailPath(communityId, appeal.appealId), {
    staleTime: 10_000,
    retry: false,
    refetchInterval: !isIndexedResolved && chain?.jurors.length === 0 ? 5_000 : false
  });
  const parsed = parseAppealDetail(detail.data);
  const indexerUnavailable = detail.isError;

  const phase = evaluateAppealPhase({
    indexedStatus: appeal.status,
    chain,
    nowMs: now
  });

  const closeWithoutPanel =
    phase.phase === "no-panel" && chain ? closeWithoutPanelState(chain.createdAt, now) : null;
  const request = requestFrom(parsed?.juryRequest ?? null, modules?.engagementsManager);

  const panel = mergeAppealPanel(chain?.jurors ?? null, parsed?.jurors ?? []);
  const isConnected = accountStatus === "connected";
  const me = address?.toLowerCase();
  const myRow = me ? panel.find((row) => row.juror.toLowerCase() === me) : undefined;
  const assignedToMe = Boolean(me && chain?.jurors.some((j) => j.toLowerCase() === me));
  const voteKey = me ? `${me}:${appeal.appealId}` : null;
  const alreadyVoted = (voteKey !== null && votedKey === voteKey) || myRow?.decision === "APPROVE" || myRow?.decision === "REJECT";

  async function run(kind: "vote" | "resolve", functionName: string, args: readonly unknown[]) {
    setError(null);
    setNotice(null);
    if (!modules?.engagementsManager) {
      setError(moduleMissingText(modulesRead, getEngagementsUiI18n().shared.engagementsModuleMissing));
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
      if (kind === "vote") {
        setVotedKey(`${address.toLowerCase()}:${appeal.appealId}`);
        setNotice({ text: t.voted, txHash: hash });
      } else {
        setNotice({ text: t.resolved, txHash: hash });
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
        <p role="status" className="break-all text-xs text-emerald-600">
          {notice.text}
          {" "}
          {t.transaction}:{" "}
          <a className="underline" href={txExplorerUrl(chainId, notice.txHash)} target="_blank" rel="noreferrer">
            {notice.txHash}
          </a>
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
          {chainFailed ? (
            <>
              {" "}
              <button type="button" className="underline" onClick={() => void refetchChain()}>
                {getModuleReadI18n().retry}
              </button>
            </>
          ) : null}
        </p>
      ) : null}

      {phase.phase === "no-panel" && chain ? (
        <div className="space-y-2 text-sm">
          <JuryWait wait={juryWait(chain.createdAt, request, now)} request={request} onAssigned={() => void Promise.all([refetchChain(), detail.refetch()])} />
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
              {!isConnected ? <p className="text-xs text-muted-foreground">{t.connectWallet}</p> : null}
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
          <p className="text-xs text-muted-foreground">{juryText.timeLeft(timeLeft(chain.deadline.getTime() - now), chain.deadline.toLocaleString())}</p>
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
    case "no-panel":
      return errors.noPanel;
    case "already-resolved":
      return errors.alreadyResolved;
    case "invalid-appeal":
      return errors.invalidAppeal;
    case "cancelled":
      return errors.cancelled;
    default:
      return fallback;
  }
}
