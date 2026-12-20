"use client";

import { formatDistanceToNow } from "date-fns";
import { useState } from "react";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";

import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "../../hooks/useCommunityModules";
import { useMissingAppealVerifiers } from "../../hooks/useEngagementChainState";
import { useGraphQLQuery } from "../../hooks/useGraphQLQuery";
import { formatAppealError, isAppealWindowOpen } from "../../lib/engagements/appeal";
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
import { Button } from "../ui/button";

function TxLink({ txHash }: { txHash: string }) {
  const chainId = useChainId();
  return (
    <a className="underline" href={txExplorerUrl(chainId, txHash)} target="_blank" rel="noreferrer">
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
  const status = normalizeEngagementStatus(engagement.status);
  const isParticipant =
    walletStatus === "connected" && Boolean(address) && address!.toLowerCase() === engagement.participant.toLowerCase();
  const hasPendingAppeal = appeals.some((a) => a.status === "PENDING");
  const canAppeal = status === "REJECTED" && isParticipant && !hasPendingAppeal;

  if (!appeals.length && !canAppeal && status !== "REJECTED") return null;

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
      {canAppeal && appeals.length > 0 ? (
        <p role="note" className="text-xs text-amber-600">
          {t.repeatAppeal(appeals.length)}
        </p>
      ) : null}
      {canAppeal ? (
        <AppealForm engagement={engagement} warnMissingVerifiers={appeals.length === 0 && isAppealWindowOpen(engagement.resolvedAt, Date.now())} />
      ) : null}
    </div>
  );
}

function AppealForm({ engagement, warnMissingVerifiers }: { engagement: EngagementNode; warnMissingVerifiers: boolean }) {
  const t = getEngagementsUiI18n().lifecycle;
  const shared = getEngagementsUiI18n().shared;
  const chainId = useChainId();
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync, isPending } = useWriteContract();
  const { modules } = useCommunityModules({ communityId: engagement.communityId, chainId, enabled: true });
  const missingVerifiers = useMissingAppealVerifiers(engagement);
  const [reason, setReason] = useState("");
  const [txHash, setTxHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!modules?.engagementsManager) {
      setError(shared.engagementsModuleMissing);
      return;
    }
    const request = {
      address: modules.engagementsManager,
      abi: COMMUNITY_MODULE_ABIS.engagements,
      functionName: "submitAppeal",
      args: [BigInt(engagement.engagementId), reason.trim()]
    } as const;
    try {
      // Simulate first so a known revert is shown as a reason and never sent.
      if (publicClient && address) await publicClient.simulateContract({ ...request, account: address });
      const hash = await writeContractAsync(request);
      setTxHash(hash);
      setReason("");
    } catch (err) {
      console.error(err);
      setError(formatAppealError(err));
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-2">
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">{t.appealReason}</span>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="min-h-[80px] rounded border border-border bg-background px-3 py-2"
        />
      </label>
      {warnMissingVerifiers && missingVerifiers ? (
        <p role="note" className="text-xs text-amber-600">
          {t.appealMissingVerifiers(missingVerifiers)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!reason.trim() || isPending}>
          {isPending ? shared.submitting : t.submitAppeal}
        </Button>
        {txHash ? (
          <span className="text-xs text-emerald-600">
            {t.appealSubmitted(txHash)}
          </span>
        ) : null}
        {error ? <span role="alert" className="text-xs text-destructive">{error}</span> : null}
      </div>
    </form>
  );
}
