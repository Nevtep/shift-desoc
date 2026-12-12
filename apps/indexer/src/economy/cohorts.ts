export type CohortState = {
  communityId: number;
  cohortId: number;
  targetRoiBps: number;
  priorityWeight: number;
  termsHash: string;
  active: boolean;
  completed: boolean;
  investedTotal: bigint;
  recoveredTotal: bigint;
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
      targetRoiBps: number;
      priorityWeight: number;
      termsHash: string;
    } & Meta)
  | ({ kind: "invested"; amount: bigint } & Meta)
  | ({ kind: "paid"; amount: bigint; recoveredTotal: bigint } & Meta)
  | ({ kind: "completed"; recoveredTotal: bigint } & Meta)
  | ({ kind: "activation"; active: boolean } & Meta);

export const buildCohortId = (communityId: number, cohortId: number) => `${communityId}:${cohortId}`;

const EVENT_NAMES: Record<CohortEvent["kind"], string> = {
  created: "CohortCreated",
  invested: "InvestmentAdded",
  paid: "CohortPaid",
  completed: "CohortCompleted",
  activation: "CohortActivationUpdated",
};

/**
 * Cohorts are created inactive-or-active by the contract; the CohortCreated event does not carry
 * the flag, so the projection starts inactive and the activation event (or the first investment,
 * which the contract only accepts on active cohorts) corrects it.
 */
export function reduceCohort(current: CohortState | null, event: CohortEvent): CohortState {
  if (event.kind === "created") {
    return {
      communityId: event.communityId,
      cohortId: event.cohortId,
      targetRoiBps: event.targetRoiBps,
      priorityWeight: event.priorityWeight,
      termsHash: event.termsHash,
      active: false,
      completed: false,
      investedTotal: 0n,
      recoveredTotal: 0n,
      createdAtBlock: event.blockNumber,
      updatedAtBlock: event.blockNumber,
      lastEventName: EVENT_NAMES.created,
      lastEventTxHash: event.txHash,
    };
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
      next.investedTotal = current.investedTotal + event.amount;
      next.active = true;
      break;
    case "paid":
      next.recoveredTotal = event.recoveredTotal;
      break;
    case "completed":
      next.recoveredTotal = event.recoveredTotal;
      next.completed = true;
      next.active = false;
      break;
    case "activation":
      next.active = event.active;
      break;
  }
  return next;
}
