"use client";

import { useWriteContract } from "../../hooks/useWriteContract";
import { EngagementJuryContainer } from "../fraud/engagement-jury.container";
import Link from "next/link";
import type { Route } from "next";
import { formatDistanceToNow } from "date-fns";

import { useGraphQLQuery } from "../../hooks/useGraphQLQuery";
import { useIpfsDocument, type IpfsDocumentResponse } from "../../hooks/useIpfsDocument";
import {
  EngagementQuery,
  type EngagementJurorAssignment,
  type EngagementQueryResult
} from "../../lib/graphql/queries";
import { useEngagementChainState } from "../../hooks/useEngagementChainState";
import { useEngagementReadiness } from "../../hooks/useEngagementReadiness";
import {
  reconcileEngagementProvenance,
  type ChainEngagement,
  type EngagementProvenance
} from "../../lib/engagements/chain-state";
import { evaluateVoteEligibility, VOTE_BLOCK_MESSAGES } from "../../lib/engagements/vote-eligibility";
import { EngagementLifecycle } from "./engagement-lifecycle";
import { JuryStatus } from "./jury-status";
import { EngagementResolveExpired } from "./engagement-resolve-expired";
import { VerificationCreditPanel } from "./verification-credit-panel";
import { EngagementReadinessBanner } from "./engagement-readiness-banner";
import { engagementStatusLabel, isEngagementVotable } from "../../lib/engagements/engagement-status";
import { parseEngagementRef } from "../../lib/engagements/engagement-id";
import { useAccount, useChainId, useReadContract } from "wagmi";
import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "../../hooks/useCommunityModules";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { communityProposalsPath } from "../../lib/governance/community-scoped-routes";
import { useToast } from "../ui/toaster";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { Button } from "../ui/button";
import { moduleMissingText } from "../../lib/community-module-read";

export type EngagementDetailProps = {
  engagementId: string;
};

export function EngagementDetail({ engagementId }: EngagementDetailProps) {
  const t = getEngagementsUiI18n().detail;
  const ref = useMemo(() => parseEngagementRef(engagementId), [engagementId]);
  const { data, isLoading, isError, refetch } = useGraphQLQuery<
    EngagementQueryResult,
    { id: string; communityId: number; engagementId: number }
  >(
    ["engagement", ref?.id ?? engagementId],
    EngagementQuery,
    ref ? { id: ref.id, communityId: ref.communityId, engagementId: ref.engagementId } : undefined,
    {
      enabled: Boolean(ref),
      // The jury arrives in somebody else's transaction, and so does the row right after submitting
      refetchInterval: ({ state: { data: last } }) =>
        last && (!last.engagement || (isEngagementVotable(last.engagement.status) && last.jurors.items.length === 0)) ? 5_000 : false
    }
  );

  const { push } = useToast();

  const engagement = data?.engagement ?? null;
  const { readiness, isLoading: isReadinessLoading } = useEngagementReadiness(ref?.communityId);
  // Read the chain when the projection can't be trusted to be current: row missing, indexer not
  // healthy, or the row is still PENDING (the only state that can be stale in a way that matters).
  const needsChainRead =
    Boolean(ref) &&
    !isLoading &&
    !isError &&
    (!engagement ||
      (!isReadinessLoading && readiness.status !== "healthy") ||
      isEngagementVotable(engagement.status));
  const { chain } = useEngagementChainState({
    communityId: ref?.communityId ?? 0,
    engagementId: ref?.engagementId ?? 0,
    enabled: needsChainRead
  });
  const provenance = reconcileEngagementProvenance(engagement?.status, chain);
  const jurorAssignments = data?.jurors.items ?? [];
  const manifestCid = engagement?.evidenceManifestCid ?? undefined;
  const { data: manifest, isLoading: isManifestLoading, isError: isManifestError } = useIpfsDocument(
    manifestCid,
    Boolean(manifestCid)
  );

  if (!ref) {
    return <p className="text-sm text-destructive">{t.invalidId(engagementId)}</p>;
  }

  if (isLoading) {
    return <p className="text-sm text-muted-foreground">{t.loading}</p>;
  }

  if (!isError && !engagement && chain) {
    return (
      <div className="space-y-6">
        <EngagementReadinessBanner communityId={ref.communityId} />
        <ChainEngagementCard engagementId={ref.engagementId} chain={chain} />
        <JuryStatus communityId={ref.communityId} engagementId={ref.engagementId} status={chain.status} indexedJurorCount={chain.jurors.length} />
        <VerificationCreditPanel communityId={ref.communityId} engagementId={ref.engagementId} />
      </div>
    );
  }

  if (!isError && !engagement) {
    return (
      <div className="space-y-3">
        <EngagementReadinessBanner communityId={ref.communityId} />
        <p className="text-sm text-muted-foreground">
          {t.notIndexed(ref.engagementId)}
        </p>
      </div>
    );
  }

  if (isError || !engagement) {
    if (isError) {
      push(t.loadFailedToast, "error");
    }
    return (
      <div className="space-y-2">
        <p className="text-sm text-destructive">{t.loadFailed}</p>
        <button className="text-xs underline" onClick={() => void refetch()}>
          {t.retry}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <EngagementReadinessBanner communityId={ref.communityId} />
      <section className="space-y-3">
        <div className="card">
          <h2 className="text-lg font-medium">{t.metadata}</h2>
          <dl className="mt-3 grid gap-2 text-sm text-muted-foreground">
            <MetadataItem label={t.valuableAction} value={String(engagement.valuableActionId)} />
            <MetadataItem label={t.participant} value={engagement.participant} />
            <MetadataItem label={t.status} value={engagementStatusLabel(engagement.status)} />
            {provenance === "chain-ahead" && chain ? (
              <MetadataItem label={t.chainStatus} value={engagementStatusLabel(chain.status)} />
            ) : null}
            <MetadataItem label={t.source} value={provenanceLabel(provenance)} />
            <MetadataItem
              label={t.submitted}
              value={formatDistanceToNow(new Date(engagement.submittedAt), { addSuffix: true })}
            />
            {engagement.resolvedAt ? (
              <MetadataItem
                label={t.resolved}
                value={formatDistanceToNow(new Date(engagement.resolvedAt), { addSuffix: true })}
              />
            ) : null}
          </dl>
          <div className="mt-3 text-xs">
            <Link className="underline" href={`${communityProposalsPath(engagement.communityId)}?engagementId=${engagement.engagementId}` as Route}>
              {t.relatedProposals}
            </Link>
          </div>
        </div>
      </section>

      <JuryStatus
        communityId={engagement.communityId}
        engagementId={engagement.engagementId}
        status={engagement.status}
        indexedJurorCount={jurorAssignments.length}
        resolvedAt={engagement.resolvedAt}
        appealed={(data?.appeals?.items.length ?? 0) > 0}
      />

      <EngagementLifecycle engagement={engagement} appeals={data?.appeals?.items ?? []} />

      <EngagementResolveExpired
        communityId={engagement.communityId}
        engagementId={engagement.engagementId}
        status={engagement.status}
      />

      <section className="space-y-3">
        <h2 className="text-lg font-medium">{t.evidence}</h2>
        {isManifestLoading ? (
          <p className="text-sm text-muted-foreground">{t.loadingManifest}</p>
        ) : isManifestError ? (
          <p className="text-sm text-destructive">{t.manifestFailed}</p>
        ) : manifest && isIpfsDocumentResponse(manifest) ? (
          <EvidenceManifest manifest={manifest} />
        ) : manifest ? (
          <p className="text-sm text-destructive">{t.manifestInvalid}</p>
        ) : (
          <p className="text-sm text-muted-foreground">{t.noManifest}</p>
        )}
      </section>

      <section className="space-y-3">
        <VerifyEngagementForm
          engagementId={engagement.engagementId}
          communityId={engagement.communityId}
          engagementStatus={engagement.status}
          assignments={jurorAssignments}
        />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-medium">{t.jurorPanel}</h2>
        {jurorAssignments.length ? (
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="py-2">{t.juror}</th>
                <th>{t.weight}</th>
                <th>{t.decision}</th>
                <th>{t.timestamp}</th>
              </tr>
            </thead>
            <tbody>
              {jurorAssignments.map((assignment) => (
                <tr key={assignment.id} className="border-t border-border">
                  <td className="min-w-24 break-all py-2 pr-2 align-top font-medium">{assignment.juror}</td>
                  <td className="py-2 align-top text-muted-foreground">{assignment.weight}</td>
                  <td className="py-2 align-top text-muted-foreground">{assignment.decision ?? t.pending}</td>
                  <td className="py-2 align-top text-muted-foreground">
                    {assignment.decidedAt
                      ? formatDistanceToNow(new Date(assignment.decidedAt), { addSuffix: true })
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-sm text-muted-foreground">{t.noJurors}</p>
        )}
      </section>

      <VerificationCreditPanel communityId={engagement.communityId} engagementId={engagement.engagementId} />

      <EngagementJuryContainer communityId={engagement.communityId} engagementId={engagement.engagementId} />
    </div>
  );
}

type JurorAssignment = EngagementJurorAssignment;

function VerifyEngagementForm({
  engagementId,
  communityId,
  engagementStatus,
  assignments
}: {
  engagementId: number;
  communityId: number;
  engagementStatus: string;
  assignments: JurorAssignment[];
}) {
  const t = getEngagementsUiI18n().detail;
  const shared = getEngagementsUiI18n().shared;
  const router = useRouter();
  const chainId = useChainId();
  const { status, address } = useAccount();
  const { writeContractAsync, isPending, error } = useWriteContract();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: true });
  const { modules } = modulesRead;
  const engagementsAddress = modules?.engagementsManager;
  const [decision, setDecision] = useState<"approve" | "reject">("approve");
  const [success, setSuccess] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const isConnected = status === "connected";
  const { chain, isError: chainReadFailed } = useEngagementChainState({
    communityId,
    engagementId,
    enabled: isConnected && isEngagementVotable(engagementStatus)
  });
  const votedRead = useReadContract({
    address: engagementsAddress,
    abi: COMMUNITY_MODULE_ABIS.engagements,
    functionName: "hasJurorVoted",
    args: [BigInt(engagementId), (address ?? "0x0000000000000000000000000000000000000000") as `0x${string}`],
    query: { enabled: isConnected && Boolean(engagementsAddress) && Boolean(address) }
  });
  const eligibility = evaluateVoteEligibility({
    account: isConnected ? address : undefined,
    chain: chainReadFailed ? null : chain,
    hasVoted: typeof votedRead.data === "boolean" ? votedRead.data : undefined,
    nowMs: Date.now()
  });
  const jurorAssignment = useMemo(() => {
    if (!address) return null;
    return assignments.find((a) => a.juror.toLowerCase() === address.toLowerCase()) ?? null;
  }, [address, assignments]);
  const isEligible = eligibility.ok && isEngagementVotable(engagementStatus);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSuccess(null);
    if (!eligibility.ok) {
      setActionError(VOTE_BLOCK_MESSAGES[eligibility.reason]);
      return;
    }
    if (!engagementsAddress) {
      setActionError(moduleMissingText(modulesRead, shared.engagementsModuleMissing));
      return;
    }
    try {
      await writeContractAsync({
        address: engagementsAddress,
        abi: COMMUNITY_MODULE_ABIS.engagements,
        functionName: "verify",
        args: [BigInt(engagementId), decision === "approve"]
      });
      setSuccess(t.verificationSubmitted);
      router.refresh();
    } catch (err) {
      console.error(err);
      setActionError(formatEngagementTxError(err, t));
    }
  }

  return (
    <form onSubmit={handleSubmit} className="card">
      <div className="flex items-center justify-between gap-2">
        <div className="space-y-1">
          <h3 className="text-base font-semibold">{t.verifyTitle}</h3>
          <p className="text-sm text-muted-foreground">{t.verifyHint}</p>
        </div>
        <span className="text-xs text-muted-foreground">{t.engagementN(engagementId)}</span>
      </div>

      <div className="mt-4 flex flex-wrap gap-3 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="decision"
            value="approve"
            checked={decision === "approve"}
            onChange={() => setDecision("approve")}
          />
          <span>{t.approve}</span>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="decision"
            value="reject"
            checked={decision === "reject"}
            onChange={() => setDecision("reject")}
          />
          <span>{t.reject}</span>
        </label>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button
 type="submit"
 disabled={!isEligible || isPending}

 >
          {isPending ? shared.submitting : t.submitVerification}
        </Button>
        {!eligibility.ok && isEngagementVotable(engagementStatus) ? (
          <span role="status" className="text-xs text-destructive">
            {VOTE_BLOCK_MESSAGES[eligibility.reason]}
          </span>
        ) : null}
        {error ? <span className="text-xs text-destructive">{error.message ?? shared.transactionFailed}</span> : null}
        {success ? <span className="text-xs text-emerald-600">{success}</span> : null}
        {actionError ? <span className="text-xs text-destructive">{actionError}</span> : null}
      </div>
    </form>
  );
}

function provenanceLabel(provenance: EngagementProvenance): string {
  const t = getEngagementsUiI18n().detail;
  const labels: Record<EngagementProvenance, string> = {
    indexed: t.provenanceIndexed,
    "chain-only": t.provenanceChainOnly,
    "chain-ahead": t.provenanceChainAhead,
    none: ""
  };
  return labels[provenance];
}

function ChainEngagementCard({ engagementId, chain }: { engagementId: number; chain: ChainEngagement }) {
  const t = getEngagementsUiI18n().detail;
  return (
    <section className="card" aria-label="chain-engagement">
      <h2 className="text-lg font-medium">{t.engagementN(engagementId)}</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        {t.chainSourceNote(provenanceLabel("chain-only"))}
      </p>
      <dl className="mt-3 grid gap-2 text-sm text-muted-foreground">
        <MetadataItem label={t.valuableAction} value={String(chain.valuableActionId)} />
        <MetadataItem label={t.participant} value={chain.participant} />
        <MetadataItem label={t.status} value={engagementStatusLabel(chain.status)} />
        <MetadataItem label={t.approvals} value={String(chain.approvals)} />
        <MetadataItem label={t.rejections} value={String(chain.rejections)} />
        <MetadataItem
          label={t.verifyDeadline}
          value={chain.verifyDeadline.getTime() ? chain.verifyDeadline.toISOString() : undefined}
        />
        <MetadataItem label={t.jurors} value={chain.jurors.join(", ") || t.noneAssigned} />
      </dl>
    </section>
  );
}

function MetadataItem({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <div className="flex items-start gap-2">
      <dt className="shrink-0 font-medium text-foreground">{label}</dt>
      <dd className="min-w-0 break-words [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}

function isIpfsDocumentResponse(value: unknown): value is IpfsDocumentResponse {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<IpfsDocumentResponse>;
  return Boolean(candidate.cid && candidate.data && candidate.version && candidate.type);
}

function EvidenceManifest({ manifest }: { manifest: IpfsDocumentResponse }) {
  const t = getEngagementsUiI18n().detail;
  if (manifest.data.type !== "claimEvidence") {
    return <p className="text-sm text-muted-foreground">{t.notEvidenceDocument}</p>;
  }

  const evidence = manifest.data.evidence ?? [];

  if (!evidence.length) {
    return <p className="text-sm text-muted-foreground">{t.noEvidenceEntries}</p>;
  }

  return (
    <ul className="space-y-2 text-sm">
      {evidence.map((item, index) => (
        <li key={`${item.cid ?? index}`} className="card-tight">
          <p className="font-medium">{item.title ?? t.evidenceN(index + 1)}</p>
          <p className="text-xs text-muted-foreground">{t.type}: {item.type ?? t.unknown}</p>
          {item.description ? <p className="mt-1 text-sm text-muted-foreground">{item.description}</p> : null}
          {item.cid ? (
            <a className="mt-2 inline-flex text-xs underline" href={`/api/ipfs/${item.cid}`} target="_blank" rel="noreferrer">
              {t.fetchContent}
            </a>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function formatEngagementTxError(err: unknown, t: ReturnType<typeof getEngagementsUiI18n>["detail"]) {
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();

  if (lower.includes("not selected") || lower.includes("not juror") || lower.includes("notauthorized")) {
    return t.notAssignedJuror;
  }
  if (lower.includes("already verified") || lower.includes("decision recorded")) {
    return t.alreadyDecided;
  }
  return message.replace(/execution reverted: ?/i, "");
}
