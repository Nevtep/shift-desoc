"use client";

import { useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { useState } from "react";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import { useWriteContract } from "../../hooks/useWriteContract";
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useGraphQLQuery } from "../../hooks/useGraphQLQuery";
import { useJuryDraw } from "../../hooks/useJuryDraw";
import { useNow } from "../../hooks/useNow";
import { appealUntil, canSubmitAppeal } from "../../lib/engagements/appeal";
import { juryErrorText, payForJury, type DrawPayClient } from "../../lib/engagements/jury-draw";
import { scheduleIndexerRefresh } from "../../lib/indexer-refresh";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { normalizeEngagementStatus } from "../../lib/engagements/engagement-status";
import {
  EngagementSbtsQuery,
  type EngagementAppeal,
  type EngagementNode,
  type EngagementSbtsQueryResult
} from "../../lib/graphql/queries";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { AppealPanel } from "./appeal-panel";
import { canRequestJury, JuryPriceNotice } from "./jury-price-notice";
import { Button } from "../ui/button";
import { moduleMissingText } from "../../lib/community-module-read";

function TxLink({ txHash }: { txHash: string }) {
  const chainId = useChainId();
  return (
    <a className="break-all underline" href={txExplorerUrl(chainId, txHash)} target="_blank" rel="noreferrer">
      {txHash}
    </a>
  );
}

export function EngagementLifecycle({
  engagement,
  appeals
}: {
  engagement: EngagementNode;
  appeals: EngagementAppeal[];
}) {
  const t = getEngagementsUiI18n().lifecycle;
  const status = normalizeEngagementStatus(engagement.status);
  const hasTallies = engagement.approvalsCount != null && engagement.rejectionsCount != null;

  return (
    <section className="space-y-3" aria-label="engagement-lifecycle">
      <h2 className="text-lg font-medium">{t.title}</h2>
      <div className="card space-y-2 text-sm text-muted-foreground">
        {hasTallies ? (
          <p>
            {t.finalVote(engagement.approvalsCount as number, engagement.rejectionsCount as number)}
          </p>
        ) : null}
        {engagement.lastEventName && engagement.lastEventTxHash ? (
          <p>
            {t.lastEvent}: <span className="font-medium text-foreground">{engagement.lastEventName}</span>
            {engagement.lastEventBlock ? t.block(engagement.lastEventBlock) : ""} — <TxLink txHash={engagement.lastEventTxHash} />
          </p>
        ) : (
          <p>{t.noEvent}</p>
        )}
        {status === "APPROVED" ? <EngagementSbtRecord engagement={engagement} /> : null}
      </div>
      <EngagementAppeals engagement={engagement} appeals={appeals} />
    </section>
  );
}

function EngagementSbtRecord({ engagement }: { engagement: EngagementNode }) {
  const t = getEngagementsUiI18n().lifecycle;
  const enabled = Boolean(engagement.resolvedTxHash);
  const { data, isLoading } = useGraphQLQuery<
    EngagementSbtsQueryResult,
    { communityId: number; subject: string; txHash: string }
  >(
    ["engagement-sbts", engagement.id, engagement.resolvedTxHash],
    EngagementSbtsQuery,
    enabled
      ? { communityId: engagement.communityId, subject: engagement.participant, txHash: engagement.resolvedTxHash as string }
      : undefined,
    { enabled }
  );
  if (isLoading) return <p>{t.checkingSbt}</p>;
  const sbt = data?.sbts.items[0];
  if (!sbt) return <p>{t.noSbt}</p>;
  return (
    <p>
      {t.sbtMinted(sbt.tokenId, sbt.kind)} — <TxLink txHash={sbt.txHash} />
    </p>
  );
}

function EngagementAppeals({ engagement, appeals }: { engagement: EngagementNode; appeals: EngagementAppeal[] }) {
  const t = getEngagementsUiI18n().lifecycle;
  const { address, status: walletStatus } = useAccount();
  const now = useNow();
  const status = normalizeEngagementStatus(engagement.status);
  const until = appealUntil(engagement.resolvedAt);
  const windowOpen = !until || now <= until.getTime();
  const isParticipant = canSubmitAppeal({
    indexedStatus: engagement.status,
    participant: engagement.participant,
    account: walletStatus === "connected" ? address : undefined
  });
  // The contract accepts one appeal per engagement
  const mayAppeal = isParticipant && appeals.length === 0;

  if (!appeals.length && status !== "REJECTED") return null;

  return (
    <div className="card space-y-3">
      <h3 className="text-base font-semibold">{t.appeals}</h3>
      {appeals.length ? (
        <ul className="space-y-2 text-sm">
          {appeals.map((appeal) => (
            <li key={appeal.id} className="card-tight">
              <p className="font-medium">
                {t.appealN(appeal.appealId, appeal.status)}
              </p>
              <p className="mt-1 text-muted-foreground">{appeal.reason}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {formatDistanceToNow(new Date(appeal.submittedAt), { addSuffix: true })} — <TxLink txHash={appeal.txHash} />
              </p>
              <AppealPanel communityId={engagement.communityId} appeal={{ appealId: appeal.appealId, status: appeal.status }} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{t.noAppeals}</p>
      )}
      <p className="text-xs text-muted-foreground">
        {t.appealHint}
      </p>
      {mayAppeal && until ? <p className="text-sm">{windowOpen ? t.appealUntil(until.toLocaleString()) : t.appealOver(until.toLocaleString())}</p> : null}
      {mayAppeal && windowOpen ? <AppealForm engagement={engagement} /> : null}
    </div>
  );
}

function AppealForm({ engagement }: { engagement: EngagementNode }) {
  const t = getEngagementsUiI18n().lifecycle;
  const shared = getEngagementsUiI18n().shared;
  const chainId = useChainId();
  const queryClient = useQueryClient();
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const modulesRead = useCommunityModules({ communityId: engagement.communityId, chainId, enabled: true });
  const { modules } = modulesRead;
  const jury = useJuryDraw({ engagements: modules?.engagementsManager, typeId: engagement.valuableActionId, appealOf: engagement.engagementId });
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!modules?.engagementsManager || !publicClient || !address) {
      setError(moduleMissingText(modulesRead, shared.engagementsModuleMissing));
      return;
    }
    setBusy(true);
    try {
      const hash = await payForJury(publicClient as DrawPayClient, writeContractAsync, {
        address: modules.engagementsManager,
        functionName: "submitAppeal",
        args: [BigInt(engagement.engagementId), reason.trim()],
        typeId: BigInt(engagement.valuableActionId),
        account: address
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(shared.transactionFailed);
      setTxHash(hash);
      scheduleIndexerRefresh(queryClient, [["engagement"]]);
    } catch (err) {
      console.error(err);
      setError(juryErrorText(err, getEngagementsUiI18n().juryErrors));
    } finally {
      setBusy(false);
    }
  }

  if (txHash) {
    return (
      <p role="status" className="break-all text-sm text-emerald-600">
        {t.appealSubmitted(txHash)}
      </p>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">{t.appealReason}</span>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="min-h-[80px] rounded border border-border bg-background px-3 py-2"
        />
      </label>
      <JuryPriceNotice communityId={engagement.communityId} jury={jury} appeal />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" busy={busy} disabled={!reason.trim() || !canRequestJury(jury)}>
          {busy ? shared.submitting : t.submitAppeal}
        </Button>
        {error ? <span role="alert" className="text-xs text-destructive">{error}</span> : null}
      </div>
    </form>
  );
}
