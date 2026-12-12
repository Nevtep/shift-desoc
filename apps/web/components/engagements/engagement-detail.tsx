"use client";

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
import { EngagementRevokeContainer } from "./engagement-revoke";
import { EngagementResolveExpired } from "./engagement-resolve-expired";
import { EngagementReadinessBanner } from "./engagement-readiness-banner";
import { engagementStatusLabel, isEngagementVotable } from "../../lib/engagements/engagement-status";
import { parseEngagementRef } from "../../lib/engagements/engagement-id";
import { useAccount, useChainId, useReadContract, useWriteContract } from "wagmi";
import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "../../hooks/useCommunityModules";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { communityProposalsPath } from "../../lib/governance/community-scoped-routes";
import { useToast } from "../ui/toaster";

export type EngagementDetailProps = {
  engagementId: string;
};

export function EngagementDetail({ engagementId }: EngagementDetailProps) {
  const ref = useMemo(() => parseEngagementRef(engagementId), [engagementId]);
  const { data, isLoading, isError, refetch } = useGraphQLQuery<
    EngagementQueryResult,
    { id: string; communityId: number; engagementId: number }
  >(
    ["engagement", ref?.id ?? engagementId],
    EngagementQuery,
    ref ? { id: ref.id, communityId: ref.communityId, engagementId: ref.engagementId } : undefined,
    { enabled: Boolean(ref) }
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
    return <p className="text-sm text-destructive">{engagementId} is not a valid engagement id (expected communityId:engagementId).</p>;
  }

  if (isLoading) {
    return <p className="text-sm text-muted-foreground">Loading engagement...</p>;
  }

  if (!isError && !engagement && chain) {
    return (
      <div className="space-y-6">
        <EngagementReadinessBanner communityId={ref.communityId} />
        <ChainEngagementCard engagementId={ref.engagementId} chain={chain} />
      </div>
    );
  }

  if (!isError && !engagement) {
    return (
      <div className="space-y-3">
        <EngagementReadinessBanner communityId={ref.communityId} />
        <p className="text-sm text-muted-foreground">
          Engagement {ref.engagementId} is not indexed yet. It will appear once the indexer catches up.
        </p>
      </div>
    );
  }

  if (isError || !engagement) {
    if (isError) {
      push("Failed to load engagement. Please retry.", "error");
    }
    return (
      <div className="space-y-2">
        <p className="text-sm text-destructive">Failed to load engagement.</p>
        <button className="text-xs underline" onClick={() => void refetch()}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <EngagementReadinessBanner communityId={ref.communityId} />
      <section className="space-y-3">
        <div className="card">
          <h2 className="text-lg font-medium">Metadata</h2>
          <dl className="mt-3 grid gap-2 text-sm text-muted-foreground">
            <MetadataItem label="Valuable Action" value={String(engagement.valuableActionId)} />
            <MetadataItem label="Participant" value={engagement.participant} />
            <MetadataItem label="Status" value={engagementStatusLabel(engagement.status)} />
            {provenance === "chain-ahead" && chain ? (
              <MetadataItem label="Chain status" value={engagementStatusLabel(chain.status)} />
            ) : null}
            <MetadataItem label="Source" value={PROVENANCE_LABELS[provenance]} />
            <MetadataItem
              label="Submitted"
              value={formatDistanceToNow(new Date(engagement.submittedAt), { addSuffix: true })}
            />
            {engagement.resolvedAt ? (
              <MetadataItem
                label="Resolved"
                value={formatDistanceToNow(new Date(engagement.resolvedAt), { addSuffix: true })}
              />
            ) : null}
          </dl>
          <div className="mt-3 text-xs">
            <Link className="underline" href={`${communityProposalsPath(engagement.communityId)}?engagementId=${engagement.engagementId}` as Route}>
              View related governance proposals
            </Link>
          </div>
        </div>
      </section>

      <EngagementLifecycle engagement={engagement} appeals={data?.appeals?.items ?? []} />

      <EngagementRevokeContainer communityId={engagement.communityId} engagementId={engagement.engagementId} status={engagement.status} />

      <EngagementResolveExpired
        communityId={engagement.communityId}
        engagementId={engagement.engagementId}
        status={engagement.status}
      />

      <section className="space-y-3">
        <h2 className="text-lg font-medium">Evidence</h2>
        {isManifestLoading ? (
          <p className="text-sm text-muted-foreground">Loading manifest...</p>
        ) : isManifestError ? (
          <p className="text-sm text-destructive">Failed to load evidence manifest.</p>
        ) : manifest && isIpfsDocumentResponse(manifest) ? (
          <EvidenceManifest manifest={manifest} />
        ) : manifest ? (
          <p className="text-sm text-destructive">Manifest response was invalid.</p>
        ) : (
          <p className="text-sm text-muted-foreground">No evidence manifest uploaded.</p>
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
        <h2 className="text-lg font-medium">Juror Panel</h2>
        {jurorAssignments.length ? (
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="py-2">Juror</th>
                <th>Weight</th>
                <th>Decision</th>
                <th>Timestamp</th>
              </tr>
            </thead>
            <tbody>
              {jurorAssignments.map((assignment) => (
                <tr key={assignment.id} className="border-t border-border">
                  <td className="py-2 align-top font-medium">{assignment.juror}</td>
                  <td className="py-2 align-top text-muted-foreground">{assignment.weight}</td>
                  <td className="py-2 align-top text-muted-foreground">{assignment.decision ?? "Pending"}</td>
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
          <p className="text-sm text-muted-foreground">Juror assignments will appear once selection occurs.</p>
        )}
      </section>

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
  const router = useRouter();
  const chainId = useChainId();
  const { status, address } = useAccount();
  const { writeContractAsync, isPending, error } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: true });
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
      setActionError("Engagements module is not registered for this community.");
      return;
    }
    try {
      await writeContractAsync({
        address: engagementsAddress,
        abi: COMMUNITY_MODULE_ABIS.engagements,
        functionName: "verify",
        args: [BigInt(engagementId), decision === "approve"]
      });
      setSuccess("Verification submitted.");
      router.refresh();
    } catch (err) {
      console.error(err);
      setActionError(formatEngagementTxError(err));
    }
  }

  return (
    <form onSubmit={handleSubmit} className="card">
      <div className="flex items-center justify-between gap-2">
        <div className="space-y-1">
          <h3 className="text-base font-semibold">Verify Engagement</h3>
          <p className="text-sm text-muted-foreground">Only assigned jurors can verify on-chain.</p>
        </div>
        <span className="text-xs text-muted-foreground">Engagement {engagementId}</span>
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
          <span>Approve</span>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="decision"
            value="reject"
            checked={decision === "reject"}
            onChange={() => setDecision("reject")}
          />
          <span>Reject</span>
        </label>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={!isEligible || isPending}
          className="btn-primary"
        >
          {isPending ? "Submitting..." : "Submit verification"}
        </button>
        {!eligibility.ok && isEngagementVotable(engagementStatus) ? (
          <span role="status" className="text-xs text-destructive">
            {VOTE_BLOCK_MESSAGES[eligibility.reason]}
          </span>
        ) : null}
        {error ? <span className="text-xs text-destructive">{error.message ?? "Transaction failed"}</span> : null}
        {success ? <span className="text-xs text-emerald-600">{success}</span> : null}
        {actionError ? <span className="text-xs text-destructive">{actionError}</span> : null}
      </div>
    </form>
  );
}

const PROVENANCE_LABELS: Record<EngagementProvenance, string> = {
  indexed: "Indexed",
  "chain-only": "Chain (not yet indexed)",
  "chain-ahead": "Chain-confirmed, indexer pending",
  none: ""
};

function ChainEngagementCard({ engagementId, chain }: { engagementId: number; chain: ChainEngagement }) {
  return (
    <section className="card" aria-label="chain-engagement">
      <h2 className="text-lg font-medium">Engagement {engagementId}</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Source: {PROVENANCE_LABELS["chain-only"]}. Read directly from the Engagements contract; the indexer has not
        projected this engagement yet.
      </p>
      <dl className="mt-3 grid gap-2 text-sm text-muted-foreground">
        <MetadataItem label="Valuable Action" value={String(chain.valuableActionId)} />
        <MetadataItem label="Participant" value={chain.participant} />
        <MetadataItem label="Status" value={engagementStatusLabel(chain.status)} />
        <MetadataItem label="Approvals" value={String(chain.approvals)} />
        <MetadataItem label="Rejections" value={String(chain.rejections)} />
        <MetadataItem
          label="Verify deadline"
          value={chain.verifyDeadline.getTime() ? chain.verifyDeadline.toISOString() : undefined}
        />
        <MetadataItem label="Jurors" value={chain.jurors.join(", ") || "None assigned yet"} />
      </dl>
    </section>
  );
}

function MetadataItem({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <div className="flex items-center gap-2">
      <dt className="font-medium text-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function isIpfsDocumentResponse(value: unknown): value is IpfsDocumentResponse {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<IpfsDocumentResponse>;
  return Boolean(candidate.cid && candidate.data && candidate.version && candidate.type);
}

function EvidenceManifest({ manifest }: { manifest: IpfsDocumentResponse }) {
  if (manifest.data.type !== "claimEvidence") {
    return <p className="text-sm text-muted-foreground">Manifest is not an engagement evidence document.</p>;
  }

  const evidence = manifest.data.evidence ?? [];

  if (!evidence.length) {
    return <p className="text-sm text-muted-foreground">Manifest contains no evidence entries.</p>;
  }

  return (
    <ul className="space-y-2 text-sm">
      {evidence.map((item, index) => (
        <li key={`${item.cid ?? index}`} className="card-tight">
          <p className="font-medium">{item.title ?? `Evidence ${index + 1}`}</p>
          <p className="text-xs text-muted-foreground">Type: {item.type ?? "unknown"}</p>
          {item.description ? <p className="mt-1 text-sm text-muted-foreground">{item.description}</p> : null}
          {item.cid ? (
            <a className="mt-2 inline-flex text-xs underline" href={`/api/ipfs/${item.cid}`} target="_blank" rel="noreferrer">
              Fetch sanitized content
            </a>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function formatEngagementTxError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();

  if (lower.includes("not selected") || lower.includes("not juror") || lower.includes("notauthorized")) {
    return "You are not an assigned juror for this engagement.";
  }
  if (lower.includes("already verified") || lower.includes("decision recorded")) {
    return "You have already submitted a decision for this engagement.";
  }
  return message.replace(/execution reverted: ?/i, "");
}
