import { formatUnits, keccak256, parseUnits, stringToHex } from "viem";

import type { InvestmentDto } from "./investments";

/**
 * Investment rounds (SHI-333): one round is one cohort. It collects money in escrow until it closes (target
 * reached or deadline passed), then releases tranches to the treasury as milestones are met. Shapes mirror the
 * indexer `GET /communities/:id/cohorts[/:cohortId]` responses (bigints as decimal strings).
 */
export type CohortStatus = "OPEN" | "COLLECTING" | "ENDED" | "FAILED";

export type CohortDto = {
  id: string;
  communityId: number;
  cohortId: number;
  /** ProjectFactory project id; "0" = the cohort collects from every sale. */
  projectId: string;
  manager: string | null;
  shareBps: number;
  targetRoiBps: number;
  targetAmount: string;
  minAmount: string;
  termsHash: string;
  status: CohortStatus;
  raised: string;
  /** Money already delivered to the community. */
  released: string;
  /** Paid back to investors so far. */
  recovered: string;
  releasesStopped: boolean;
  reservedBps: number;
  collectingBps: number;
  investors: number;
  /** Still owed to investors at the recovery target. */
  owedTotal: string;
  roiProgressBps: number;
  createdAt: string;
  updatedAt: string;
};

export type CohortConfigDto = {
  communityId: number;
  revenueRouter: string | null;
  cohortManager: string | null;
  investorApproval: string | null;
  arbitrator: string | null;
  arbitratorExtraData: string | null;
};

export type RoundDto = {
  id: string;
  communityId: number;
  cohortId: number;
  manager: string;
  termsHash: string;
  documentHash: string;
  /** Unix seconds. */
  deadline: string;
  /** Seconds, per milestone. */
  objectionWindow: string;
  tranches: number;
  trancheBps: number[];
  arbitrator: string | null;
  releasedTranches: number;
  releasedTotal: string;
  withdrawnTotal: string;
  refundOpen: boolean;
  treasury: string | null;
};

export type MilestoneStatus = "NONE" | "SUBMITTED" | "OBJECTED" | "DISPUTED" | "MET" | "NOT_MET" | "LATE";

export type MilestoneDto = {
  id: string;
  communityId: number;
  cohortId: number;
  /** Tranche this milestone releases (k >= 1). */
  tranche: number;
  milestoneHash: string;
  dueDate: string;
  status: MilestoneStatus;
  evidenceHash: string | null;
  windowEnd: string | null;
  objectedWeight: string;
  objectors: number;
  objectedAt: string | null;
  disputedAt: string | null;
  disputeId: string | null;
  ruling: string | null;
  releasedAmount: string | null;
  objections: Array<{ investor: string; weight: string; at: string }>;
};

export type CohortInvestorDto = {
  id: string;
  investor: string;
  invested: string;
  tokenIds: string[];
  withdrawn: string | null;
  withdrawnAt: string | null;
};

export type CohortDetailDto = {
  cohort: CohortDto;
  round: RoundDto | null;
  milestones: MilestoneDto[];
  investors: CohortInvestorDto[];
  investments: InvestmentDto[];
};

/**
 * For the objectors to request the jury: InvestmentCohortManager.ARBITRATION_REQUEST_PERIOD. Managers from before it
 * existed give the same 30 days.
 */
export const ARBITRATION_REQUEST_PERIOD = 30 * 86_400;

/** A bytes32 stays as-is; any other non-empty text is keccak256-hashed (the contract stores only the hash). */
export function toContentHash(raw: string): `0x${string}` {
  const value = raw.trim();
  if (!value) throw new Error("missing-document");
  if (/^0x[0-9a-fA-F]{64}$/.test(value)) return value as `0x${string}`;
  return keccak256(stringToHex(value));
}

/** Basis points as a percentage ("12.5%"). */
export function formatPercent(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}

/** Base-unit strings in token units once decimals are known; raw otherwise. */
export function formatCohortAmount(raw: string | null | undefined, decimals: number | null): string {
  if (raw === null || raw === undefined) return "—";
  if (decimals === null || !/^\d+$/.test(raw)) return raw;
  return formatUnits(BigInt(raw), decimals);
}

export function roundProgress(c: Pick<CohortDto, "raised" | "targetAmount" | "minAmount">) {
  const raised = BigInt(c.raised);
  const target = BigInt(c.targetAmount);
  return {
    raisedBps: target === 0n ? 0 : Number((raised * 10_000n) / target),
    minReached: raised >= BigInt(c.minAmount),
    targetReached: raised >= target,
  };
}

/** S14: anyone closes an open round once its target is reached or its deadline passed. `now` in seconds. */
export function canCloseRound(c: Pick<CohortDto, "status" | "raised" | "targetAmount">, r: Pick<RoundDto, "deadline">, now: number): boolean {
  if (c.status !== "OPEN") return false;
  return BigInt(c.raised) >= BigInt(c.targetAmount) || BigInt(now) > BigInt(r.deadline);
}

/**
 * What `withdraw` pays this investor: everything when the round failed, the unreleased part when refunds opened
 * (a late or rejected milestone); null when there is nothing to withdraw (mirrors InvestmentCohortManager.withdraw).
 */
export function withdrawableAmount(
  c: Pick<CohortDto, "status" | "raised">,
  r: Pick<RoundDto, "refundOpen" | "releasedTotal">,
  me: Pick<CohortInvestorDto, "invested" | "withdrawn">
): bigint | null {
  const invested = BigInt(me.invested);
  if (me.withdrawn !== null || invested === 0n) return null;
  if (c.status === "FAILED") return invested;
  if (!r.refundOpen) return null;
  const raised = BigInt(c.raised);
  return raised === 0n ? 0n : (invested * (raised - BigInt(r.releasedTotal))) / raised;
}

/** The milestone that releases the next tranche, while releases go on (InvestmentCohortManager._nextMilestone). */
export function pendingMilestone(r: Pick<RoundDto, "releasedTranches" | "tranches" | "refundOpen">, milestones: MilestoneDto[]): MilestoneDto | null {
  const k = r.releasedTranches;
  if (k === 0 || k >= r.tranches || r.refundOpen) return null;
  return milestones.find((m) => m.tranche === k) ?? null;
}

export type MilestoneActions = { submit: boolean; object: boolean; requestArbitration: boolean; finalize: boolean };

/**
 * Actions the contract accepts on the pending milestone at `now` (seconds). `arbitrationTimeout` is the
 * `ARBITRATION_TIMEOUT` of the round's own manager, which changed between versions; null while it is not read.
 */
export function milestoneActions(
  m: Pick<MilestoneDto, "status" | "dueDate" | "windowEnd" | "objectedAt" | "disputedAt">,
  now: number,
  arbitrationTimeout: number | null
): MilestoneActions {
  const t = BigInt(now);
  const after = (from: string | null, span: bigint) => from !== null && t > BigInt(from) + span;
  switch (m.status) {
    case "NONE":
      return { submit: t <= BigInt(m.dueDate), object: false, requestArbitration: false, finalize: t > BigInt(m.dueDate) };
    case "SUBMITTED": {
      const open = m.windowEnd !== null && t <= BigInt(m.windowEnd);
      return { submit: false, object: open, requestArbitration: false, finalize: m.windowEnd !== null && !open };
    }
    case "OBJECTED": {
      const late = after(m.objectedAt, BigInt(ARBITRATION_REQUEST_PERIOD));
      return { submit: false, object: false, requestArbitration: m.objectedAt !== null && !late, finalize: late };
    }
    case "DISPUTED":
      return { submit: false, object: false, requestArbitration: false, finalize: arbitrationTimeout !== null && after(m.disputedAt, BigInt(arbitrationTimeout)) };
    default:
      return { submit: false, object: false, requestArbitration: false, finalize: false };
  }
}

/** More than half of what the cohort raised (InvestmentCohortManager / InvestorApproval majority). */
export function objectionMajority(weight: string, raised: string): boolean {
  return BigInt(weight) * 2n > BigInt(raised);
}

export type RoundForm = {
  projectId: string;
  sharePercent: string;
  recoveryPercent: string;
  targetAmount: string;
  minAmount: string;
  /** YYYY-MM-DD (UTC midnight). */
  deadline: string;
  objectionWindowDays: string;
  /** Plain-language terms (text or bytes32). */
  document: string;
  /** Comma separated percentages that sum to 100; the first is released at close. */
  tranchePercents: string;
  /** Comma separated dates, one per milestone. */
  dueDates: string;
  /** Milestones separated by ";" or new lines. */
  milestones: string;
};

export type RoundTerms = {
  projectId: bigint;
  shareBps: number;
  targetRoiBps: number;
  targetAmount: bigint;
  minAmount: bigint;
  deadline: bigint;
  objectionWindow: bigint;
  documentHash: `0x${string}`;
  trancheBps: number[];
  dueDates: bigint[];
  milestoneHashes: `0x${string}`[];
};

export type RoundInputError =
  | "invalid-project"
  | "invalid-share"
  | "invalid-recovery"
  | "invalid-amount"
  | "invalid-minimum"
  | "min-above-target"
  | "minimum-too-small"
  | "invalid-deadline"
  | "invalid-window"
  | "missing-document"
  | "invalid-tranches"
  | "tranches-sum"
  | "due-dates-count"
  | "due-dates-order"
  | "milestones-count";

const DAY = 86_400n;

function percentBps(raw: string, code: RoundInputError, max: number): number {
  const value = raw.trim();
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(value)) throw new Error(code);
  const [whole, fraction = ""] = value.split(".");
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (bps > max) throw new Error(code);
  return bps;
}

function dateSeconds(raw: string, code: RoundInputError): bigint {
  const value = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(code);
  const ms = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new Error(code);
  return BigInt(ms / 1000);
}

function amount(raw: string, decimals: number | null, code: RoundInputError = "invalid-amount"): bigint {
  const value = raw.trim();
  const match = /^\d+(?:\.(\d+))?$/.exec(value);
  if (!match || (match[1]?.length ?? 0) > (decimals ?? 0)) throw new Error(code);
  return parseUnits(value, decimals ?? 0);
}

const list = (raw: string, separator: RegExp) =>
  raw
    .split(separator)
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * `InvestmentCohortManager.createRound(RoundTerms)` from the admin form. Amounts are in investment-token units
 * (`decimals` null: base units). Throws a `RoundInputError` code; the contract re-checks everything.
 */
export function buildRoundTerms(form: RoundForm, decimals: number | null): RoundTerms {
  const project = form.projectId.trim() || "0";
  if (!/^\d+$/.test(project)) throw new Error("invalid-project");
  const shareBps = percentBps(form.sharePercent, "invalid-share", 10_000);
  if (shareBps === 0) throw new Error("invalid-share");
  const targetRoiBps = percentBps(form.recoveryPercent, "invalid-recovery", 65_535);
  if (targetRoiBps < 10_000) throw new Error("invalid-recovery");
  const targetAmount = amount(form.targetAmount, decimals);
  if (targetAmount === 0n) throw new Error("invalid-amount");
  // CohortRegistry.createCohort rejects a zero minimum.
  const minAmount = amount(form.minAmount, decimals, "invalid-minimum");
  if (minAmount === 0n) throw new Error("invalid-minimum");
  if (minAmount > targetAmount) throw new Error("min-above-target");
  const deadline = dateSeconds(form.deadline, "invalid-deadline");
  const documentHash = toContentHash(form.document);

  const trancheBps = list(form.tranchePercents, /,/).map((p) => percentBps(p, "invalid-tranches", 10_000));
  if (trancheBps.length === 0 || trancheBps.some((b) => b === 0)) throw new Error("invalid-tranches");
  if (trancheBps.reduce((a, b) => a + b, 0) !== 10_000) throw new Error("tranches-sum");
  // A round closing at its minimum must still fund every part but the last (which takes the remainder): the contract
  // rejects a round where minAmount * trancheBps[i] / 10000 rounds to zero.
  if (trancheBps.slice(0, -1).some((bps) => (minAmount * BigInt(bps)) / 10_000n === 0n)) throw new Error("minimum-too-small");
  const milestones = trancheBps.length - 1;

  const days = form.objectionWindowDays.trim() || "0";
  if (!/^\d+$/.test(days) || (milestones > 0 && Number(days) === 0)) throw new Error("invalid-window");

  const dueDates = list(form.dueDates, /,/).map((d) => dateSeconds(d, "due-dates-order"));
  if (dueDates.length !== milestones) throw new Error("due-dates-count");
  dueDates.reduce((previous, date) => {
    if (date <= previous) throw new Error("due-dates-order");
    return date;
  }, deadline);
  const milestoneHashes = list(form.milestones, /;|\n/).map(toContentHash);
  if (milestoneHashes.length !== milestones) throw new Error("milestones-count");

  return {
    projectId: BigInt(project),
    shareBps,
    targetRoiBps,
    targetAmount,
    minAmount,
    deadline,
    objectionWindow: BigInt(days) * DAY,
    documentHash,
    trancheBps,
    dueDates,
    milestoneHashes,
  };
}
