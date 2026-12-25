const BPS = 10000n;

/** CohortRegistry.Status (NONE is never projected: a row exists only after CohortCreated). */
export type CohortStatus = "OPEN" | "COLLECTING" | "ENDED" | "FAILED";

export type CohortState = {
  communityId: number;
  cohortId: number;
  projectId: bigint;
  manager: string | null;
  shareBps: number;
  targetRoiBps: number;
  targetAmount: bigint;
  minAmount: bigint;
  termsHash: string;
  status: CohortStatus;
  raised: bigint;
  released: bigint;
  recovered: bigint;
  releasesStopped: boolean;
  reservedBps: number;
  collectingBps: number;
  investors: number;
  createdAtBlock: bigint;
  updatedAtBlock: bigint;
  lastEventName: string;
  lastEventTxHash: string;
};

type Meta = { blockNumber: bigint; txHash: string };

export type CohortEvent =
  | ({
      kind: "created";
      communityId: number;
      cohortId: number;
      projectId: bigint;
      manager: string | null;
      shareBps: number;
      targetRoiBps: number;
      targetAmount: bigint;
      minAmount: bigint;
      termsHash: string;
    } & Meta)
  | ({ kind: "invested"; amount: bigint; newInvestor: boolean } & Meta)
  | ({ kind: "closed"; raised: bigint } & Meta)
  | ({ kind: "failed"; raised: bigint } & Meta)
  | ({ kind: "released"; releasedTotal: bigint } & Meta)
  | ({ kind: "stopped"; releasedTotal: bigint } & Meta)
  | ({ kind: "paid"; recoveredTotal: bigint } & Meta)
  | ({ kind: "completed"; recoveredTotal: bigint } & Meta);

export const buildCohortId = (communityId: number, cohortId: number) => `${communityId}:${cohortId}`;

const EVENT_NAMES: Record<CohortEvent["kind"], string> = {
  created: "CohortCreated",
  invested: "InvestmentAdded",
  closed: "RoundClosed",
  failed: "RoundFailed",
  released: "ShareReleased",
  stopped: "ReleasesStopped",
  paid: "CohortPaid",
  completed: "CohortCompleted",
};

type ShareInput = Pick<CohortState, "status" | "shareBps" | "targetAmount" | "raised" | "released" | "releasesStopped">;

/** Money that will ever reach the community: once releases stop, only what was released (CohortRegistry._basis). */
const basis = (c: ShareInput) => (c.releasesStopped ? c.released : c.raised);

/** CohortRegistry.reservedBps: the whole share while raising, then proportional to the money kept. */
export function reservedBpsOf(c: ShareInput): number {
  if (c.status === "OPEN") return c.shareBps;
  if (c.status !== "COLLECTING" || c.targetAmount === 0n) return 0;
  return Number((BigInt(c.shareBps) * basis(c)) / c.targetAmount);
}

/** CohortRegistry.collectingBps: proportional to what was released. */
export function collectingBpsOf(c: ShareInput): number {
  if (c.status !== "COLLECTING" || c.targetAmount === 0n) return 0;
  return Number((BigInt(c.shareBps) * c.released) / c.targetAmount);
}

/** CohortRegistry.owedTotal: still owed at the return target, counting money not yet released (approval weight). */
export function owedTotalOf(c: ShareInput & Pick<CohortState, "targetRoiBps" | "recovered">): bigint {
  if (c.status !== "OPEN" && c.status !== "COLLECTING") return 0n;
  const due = (basis(c) * BigInt(c.targetRoiBps)) / BPS;
  return due > c.recovered ? due - c.recovered : 0n;
}

/** Recovered over the return target on the money kept, in bps (capped at 100%). */
export function roiProgressBpsOf(c: ShareInput & Pick<CohortState, "targetRoiBps" | "recovered">): number {
  const target = (basis(c) * BigInt(c.targetRoiBps)) / BPS;
  if (target === 0n) return 0;
  return Math.min(Number((c.recovered * BPS) / target), 10000);
}

/** A weight is a cohort majority when it is more than half of what the cohort raised (InvestorApproval._majority). */
export const isCohortMajority = (weight: bigint, raised: bigint) => weight * 2n > raised;

const withShares = (c: CohortState): CohortState => ({ ...c, reservedBps: reservedBpsOf(c), collectingBps: collectingBpsOf(c) });

export function reduceCohort(current: CohortState | null, event: CohortEvent): CohortState {
  if (event.kind === "created") {
    return withShares({
      communityId: event.communityId,
      cohortId: event.cohortId,
      projectId: event.projectId,
      manager: event.manager,
      shareBps: event.shareBps,
      targetRoiBps: event.targetRoiBps,
      targetAmount: event.targetAmount,
      minAmount: event.minAmount,
      termsHash: event.termsHash,
      status: "OPEN",
      raised: 0n,
      released: 0n,
      recovered: 0n,
      releasesStopped: false,
      reservedBps: 0,
      collectingBps: 0,
      investors: 0,
      createdAtBlock: event.blockNumber,
      updatedAtBlock: event.blockNumber,
      lastEventName: EVENT_NAMES.created,
      lastEventTxHash: event.txHash,
    });
  }
  if (!current) throw new Error("cohort event out of order: no cohort created yet");

  const next: CohortState = {
    ...current,
    updatedAtBlock: event.blockNumber,
    lastEventName: EVENT_NAMES[event.kind],
    lastEventTxHash: event.txHash,
  };
  switch (event.kind) {
    case "invested":
      next.raised = current.raised + event.amount;
      if (event.newInvestor) next.investors = current.investors + 1;
      break;
    case "closed":
      next.status = "COLLECTING";
      next.raised = event.raised;
      break;
    case "failed":
      next.status = "FAILED";
      next.raised = event.raised;
      break;
    case "released":
      next.released = event.releasedTotal;
      break;
    case "stopped":
      next.released = event.releasedTotal;
      next.releasesStopped = true;
      break;
    case "paid":
      next.recovered = event.recoveredTotal;
      break;
    case "completed":
      next.recovered = event.recoveredTotal;
      next.status = "ENDED";
      break;
  }
  return withShares(next);
}

/** InvestmentCohortManager.MilestoneStatus, by enum value. */
export const MILESTONE_STATUSES = ["NONE", "SUBMITTED", "OBJECTED", "DISPUTED", "MET", "NOT_MET", "LATE"] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];

export const milestoneStatusLabel = (value: number): MilestoneStatus => MILESTONE_STATUSES[value] ?? "NONE";

export const buildRoundMilestoneId = (communityId: number, cohortId: number, tranche: number) => `${communityId}:${cohortId}:${tranche}`;
export const buildCohortInvestorId = (communityId: number, cohortId: number, investor: string) =>
  `${communityId}:${cohortId}:${investor.toLowerCase()}`;
export const buildRoundDisputeId = (communityId: number, arbitrator: string, disputeId: bigint) =>
  `${communityId}:${arbitrator.toLowerCase()}:${disputeId}`;
