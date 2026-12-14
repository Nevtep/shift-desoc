export type PlanStatus = "committing" | "active" | "refunding" | "completed";

export type PlanState = {
  communityId: number;
  planId: number;
  termsHash: string;
  tranches: number;
  cohortIds: number[];
  status: PlanStatus;
  totalCommit: bigint;
  investors: number;
  releasedTranches: number;
  releasedTotal: bigint;
};

export type PlanEvent =
  | { kind: "created"; communityId: number; planId: number; termsHash: string; tranches: number; cohortIds: number[] }
  | { kind: "committed"; amount: bigint; newInvestor: boolean }
  | { kind: "closed"; totalCommit: bigint; investors: number }
  | { kind: "released"; tranche: number; total: bigint }
  | { kind: "refundEnabled" };

export const buildPlanId = (communityId: number, planId: number) => `${communityId}:${planId}`;
export const buildMilestoneId = (communityId: number, planId: number, tranche: number) => `${communityId}:${planId}:${tranche}`;
export const buildCommitmentId = (communityId: number, planId: number, investor: string) =>
  `${communityId}:${planId}:${investor.toLowerCase()}`;

/** Staged capital release (SHI-293): committing -> active (tranche 0 released) -> completed, or refunding. */
export function reducePlan(current: PlanState | null, event: PlanEvent): PlanState {
  if (event.kind === "created") {
    return {
      communityId: event.communityId,
      planId: event.planId,
      termsHash: event.termsHash,
      tranches: event.tranches,
      cohortIds: event.cohortIds,
      status: "committing",
      totalCommit: 0n,
      investors: 0,
      releasedTranches: 0,
      releasedTotal: 0n,
    };
  }
  if (!current) throw new Error("capital plan event out of order: no plan created yet");
  switch (event.kind) {
    case "committed":
      // Live totals: a refund can be enabled after the deadline without CommitmentsClosed ever being emitted.
      return { ...current, totalCommit: current.totalCommit + event.amount, investors: current.investors + (event.newInvestor ? 1 : 0) };
    case "closed":
      return { ...current, status: current.status === "refunding" ? "refunding" : "active", totalCommit: event.totalCommit, investors: event.investors };
    case "refundEnabled":
      return { ...current, status: "refunding" };
    case "released": {
      const releasedTranches = current.releasedTranches + 1;
      const status: PlanStatus =
        current.status === "refunding" ? "refunding" : releasedTranches >= current.tranches ? "completed" : current.status;
      return { ...current, status, releasedTranches, releasedTotal: current.releasedTotal + event.total };
    }
  }
}

export type CommitmentState = { communityId: number; planId: number; investor: string; committed: bigint; refunded: bigint };

export type CommitmentEvent = { kind: "committed" | "refunded"; communityId: number; planId: number; investor: string; amount: bigint };

export function reduceCommitment(current: CommitmentState | null, event: CommitmentEvent): CommitmentState {
  const base: CommitmentState = current ?? {
    communityId: event.communityId,
    planId: event.planId,
    investor: event.investor.toLowerCase(),
    committed: 0n,
    refunded: 0n,
  };
  return event.kind === "committed"
    ? { ...base, committed: base.committed + event.amount }
    : { ...base, refunded: base.refunded + event.amount };
}

export type MilestoneStatus = "submitted" | "validated" | "failed" | "released";

export type MilestoneState = {
  communityId: number;
  planId: number;
  tranche: number;
  status: MilestoneStatus;
  evidenceHash: string | null;
  windowEnd: bigint | null;
  votesFor: bigint;
  votesAgainst: bigint;
  attestedOk: number;
  attestedRejected: number;
  releasedTotal: bigint;
};

export type MilestoneEvent =
  | { kind: "submitted"; communityId: number; planId: number; tranche: number; evidenceHash: string; windowEnd: bigint }
  | { kind: "voted"; support: boolean; weight: bigint }
  | { kind: "attested"; ok: boolean }
  | { kind: "validated" }
  | { kind: "failed" }
  | { kind: "released"; total: bigint; communityId?: number; planId?: number; tranche?: number };

export function reduceMilestone(current: MilestoneState | null, event: MilestoneEvent): MilestoneState {
  if (event.kind === "submitted") {
    return {
      communityId: event.communityId,
      planId: event.planId,
      tranche: event.tranche,
      status: "submitted",
      evidenceHash: event.evidenceHash,
      windowEnd: event.windowEnd,
      votesFor: 0n,
      votesAgainst: 0n,
      attestedOk: 0,
      attestedRejected: 0,
      releasedTotal: 0n,
    };
  }
  // Tranche 0 is released by closeCommitments with no milestone: the release creates the row.
  const base: MilestoneState | null =
    current ??
    (event.kind === "released" && event.communityId !== undefined
      ? {
          communityId: event.communityId,
          planId: event.planId as number,
          tranche: event.tranche as number,
          status: "validated",
          evidenceHash: null,
          windowEnd: null,
          votesFor: 0n,
          votesAgainst: 0n,
          attestedOk: 0,
          attestedRejected: 0,
          releasedTotal: 0n,
        }
      : null);
  if (!base) throw new Error("milestone event out of order: no milestone submitted yet");
  switch (event.kind) {
    case "voted":
      return event.support ? { ...base, votesFor: base.votesFor + event.weight } : { ...base, votesAgainst: base.votesAgainst + event.weight };
    case "attested":
      return event.ok ? { ...base, attestedOk: base.attestedOk + 1 } : { ...base, attestedRejected: base.attestedRejected + 1 };
    case "validated":
      return { ...base, status: "validated" };
    case "failed":
      return { ...base, status: "failed" };
    case "released":
      return { ...base, status: "released", releasedTotal: event.total };
  }
}
