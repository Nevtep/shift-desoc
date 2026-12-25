import type { Address } from "viem";

import { sameAddress, type RefusalReason, type WorkOffer } from "./offer";

// Who can do what and when, as WorkOffers.sol decides it. The contract stays the authority: every call is simulated
// before it is sent. These rules only keep the screens from offering something that would fail.

/** Calls of whoever put up the money. For treasury offers each one has its own permission. */
export const MANAGER_CALLS = ["chooseWorker", "accept", "object", "submitEvidence", "cancel"] as const;
export type ManagerCall = (typeof MANAGER_CALLS)[number];

export type OfferAction = ManagerCall | "take" | "deliver" | "giveBack" | "startReview" | "disputeRejection" | "settle" | "reopen";

export type OfferViewer = {
  address: Address;
  isMember: boolean;
  /** `taskOf`: the offer they have to deliver, 0 = none. */
  heldTask: bigint;
  /** `cannotTakeAgain` for this offer. */
  cannotTakeAgain: boolean;
  /** Why, when the indexer already knows. */
  refusal?: RefusalReason;
  /** Treasury offers: the position to act with in each call this account may make (0 = as the authority). */
  permits: Partial<Record<ManagerCall, bigint>>;
};

/** Where the jury's decision about the delivered engagement is. */
export type JuryState =
  | { phase: "appealed" | "unknown" }
  /** `drawing`: the jury is requested with the engagement and arrives on its own. `until`: after it anyone can close. */
  | { phase: "drawing" | "voting" | "appealOpen"; until?: number }
  | { phase: "expired"; noJury: boolean }
  | { phase: "final"; approved?: boolean };

export type OfferFacts = {
  /** Time of the latest block, in seconds. */
  now: number;
  paused: boolean;
  /** `ARBITRATION_TIMEOUT` of the offer's contract. */
  arbitrationTimeout: number;
  /** The community no longer uses the engagements contract this offer was published with. */
  engagementsReplaced: boolean;
  /** The chosen worker already had this offer, so the funder has to choose again. */
  chosenCannotTake: boolean;
  jury: JuryState;
  viewer: OfferViewer | null;
};

/** The contract compares with `>` on both sides: the second of the deadline still belongs to whoever has it. */
const passed = (now: number, time: number | null): boolean => time !== null && now > time;

export const arbitrationEnds = (offer: WorkOffer, arbitrationTimeout: number): number | null =>
  offer.disputedAt === null ? null : offer.disputedAt + arbitrationTimeout;

/** The position this account acts with in a call of whoever put up the money; null = it cannot make the call. */
export function managerToken(offer: WorkOffer, viewer: OfferViewer, call: ManagerCall): bigint | null {
  if (!offer.fromTreasury) return sameAddress(viewer.address, offer.funder) ? 0n : null;
  if (sameAddress(viewer.address, offer.worker)) return null; // Nobody decides about work they did
  return viewer.permits[call] ?? null;
}

export type TakeBlocker =
  | { reason: "paused" | "engagementsReplaced" | "notMember" | "ownOffer" }
  | { reason: "notChosen"; chosen: Address }
  | { reason: "holdsTask"; offerId: bigint }
  | { reason: "cannotTakeAgain"; why: RefusalReason | null };

/** Everything that stops this account from taking an open offer now. */
export function takeBlockers(offer: WorkOffer, facts: OfferFacts): TakeBlocker[] {
  const { viewer } = facts;
  const blockers: TakeBlocker[] = [];
  if (facts.paused) blockers.push({ reason: "paused" });
  if (facts.engagementsReplaced) blockers.push({ reason: "engagementsReplaced" });
  if (!viewer) return blockers;
  if (sameAddress(viewer.address, offer.funder)) return [...blockers, { reason: "ownOffer" }];
  if (offer.chosenWorker) {
    if (!sameAddress(viewer.address, offer.chosenWorker)) return [...blockers, { reason: "notChosen", chosen: offer.chosenWorker }];
  } else if (!viewer.isMember) {
    blockers.push({ reason: "notMember" });
  }
  if (viewer.cannotTakeAgain) blockers.push({ reason: "cannotTakeAgain", why: viewer.refusal ?? null });
  if (viewer.heldTask !== 0n) blockers.push({ reason: "holdsTask", offerId: viewer.heldTask });
  return blockers;
}

/** What this account can do with the offer right now. */
export function availableActions(offer: WorkOffer, facts: OfferFacts): OfferAction[] {
  const { viewer, now } = facts;
  if (!viewer) return [];
  const isWorker = sameAddress(viewer.address, offer.worker);
  const managed = (...calls: ManagerCall[]): OfferAction[] => calls.filter((call) => managerToken(offer, viewer, call) !== null);

  switch (offer.status) {
    case "OPEN":
      return [...(takeBlockers(offer, facts).length === 0 ? (["take"] as const) : []), ...managed("chooseWorker", "cancel")];
    case "TAKEN": {
      const late = passed(now, offer.deadline);
      return [
        ...(isWorker && !late ? (["deliver"] as const) : []),
        ...(isWorker ? (["giveBack"] as const) : []),
        ...(late ? (["reopen"] as const) : []),
        ...(late ? managed("cancel") : []),
      ];
    }
    case "DELIVERED":
      return facts.jury.phase === "final" ? ["startReview"] : [];
    case "REVIEW":
      return passed(now, offer.reviewEnds) ? [...managed("accept"), "settle"] : managed("accept", "object");
    case "REJECTED":
      if (passed(now, offer.reviewEnds)) return ["reopen", ...managed("cancel")];
      return isWorker ? ["disputeRejection"] : [];
    case "DISPUTED":
      return [
        ...(isWorker ? (["submitEvidence"] as const) : managed("submitEvidence")),
        ...(passed(now, arbitrationEnds(offer, facts.arbitrationTimeout)) ? (["settle"] as const) : []),
      ];
    case "RULED_WORKER":
    case "RULED_FUNDER":
      return ["settle"];
    default:
      return [];
  }
}

export type StepWho = "member" | "chosen" | "worker" | "funder" | "anyone" | "jury" | "appealJury" | "arbitrator" | "authority";
export type StepKey =
  | "take" | "chooseAgain" | "cancelReplaced" | "unpause"
  | "deliver" | "reopen" | "cancel"
  | "juryDraw" | "juryVote" | "juryExpired" | "juryMissing" | "appeal" | "appealVote" | "startReview"
  | "acceptOrObject" | "disputeRejection" | "ruling"
  | "settlePay" | "settleRefund" | "settleSilent";
/** `until`: last second to do it. `from`: it becomes possible after that second. */
export type NextStep = { step: StepKey; who: StepWho; until?: number; from?: number };

function juryStep(jury: JuryState): NextStep[] {
  switch (jury.phase) {
    case "drawing":
      return [
        { step: "juryDraw", who: "jury", ...(jury.until ? { until: jury.until } : {}) },
        ...(jury.until ? [{ step: "juryMissing", who: "anyone", from: jury.until } as const] : []),
      ];
    case "expired":
      return [{ step: jury.noJury ? "juryMissing" : "juryExpired", who: "anyone" }];
    case "appealed":
      return [{ step: "appealVote", who: "appealJury" }];
    case "appealOpen":
      return [
        { step: "appeal", who: "worker", ...(jury.until ? { until: jury.until } : {}) },
        { step: "startReview", who: "anyone", ...(jury.until ? { from: jury.until } : {}) },
      ];
    case "final":
      return [{ step: "startReview", who: "anyone" }];
    case "voting":
      return [{ step: "juryVote", who: "jury", ...(jury.until ? { until: jury.until } : {}) }];
    default:
      return [{ step: "juryVote", who: "jury" }];
  }
}

/** What has to happen next, until when and who can do it. The second step is what follows if the first does not happen. */
export function nextSteps(offer: WorkOffer, facts: Omit<OfferFacts, "viewer">): NextStep[] {
  const { now } = facts;
  /** `own` while there is time; afterwards `then` is open to everyone. */
  const withLimit = (limit: number | null, own: Omit<NextStep, "until">, then: StepKey, late: NextStep[] = [{ step: then, who: "anyone" }]): NextStep[] =>
    limit === null || passed(now, limit) ? late : [{ ...own, until: limit }, { step: then, who: "anyone", from: limit }];
  const failed: NextStep[] = [{ step: "reopen", who: "anyone" }, { step: "cancel", who: "funder" }];

  switch (offer.status) {
    case "OPEN":
      if (facts.engagementsReplaced) return [{ step: "cancelReplaced", who: "funder" }];
      if (facts.paused) return [{ step: "unpause", who: "authority" }];
      if (offer.chosenWorker && facts.chosenCannotTake) return [{ step: "chooseAgain", who: "funder" }];
      return [{ step: "take", who: offer.chosenWorker ? "chosen" : "member" }];
    case "TAKEN":
      return withLimit(offer.deadline, { step: "deliver", who: "worker" }, "reopen", failed);
    case "DELIVERED":
      return juryStep(facts.jury);
    case "REVIEW":
      return withLimit(offer.reviewEnds, { step: "acceptOrObject", who: "funder" }, "settlePay");
    case "REJECTED":
      return withLimit(offer.reviewEnds, { step: "disputeRejection", who: "worker" }, "reopen", failed);
    case "DISPUTED":
      return withLimit(arbitrationEnds(offer, facts.arbitrationTimeout), { step: "ruling", who: "arbitrator" }, "settleSilent");
    case "RULED_WORKER":
      return [{ step: "settlePay", who: "anyone" }];
    case "RULED_FUNDER":
      return [{ step: "settleRefund", who: "anyone" }];
    default:
      return [];
  }
}

/** The offer's action type and this account's standing in it, read from the community's contracts. */
export type ActionFacts = {
  active: boolean;
  /** `getParticipantCooldown`: when they can submit this action again. */
  nextAllowed: number;
  openEngagements: number;
  maxConcurrent: number;
  panelSize: number;
  eligibleVerifiers: number;
  /** A worker is never a juror of their own work. */
  isVerifier: boolean;
};

export type TakeWarning =
  | { kind: "inactiveAction" }
  | { kind: "cooldown"; until: number; pastDeadline: boolean }
  | { kind: "openLimit"; open: number; max: number }
  | { kind: "fewVerifiers"; needed: number; available: number };

/** Reasons why taking would be allowed but the work could not be submitted, or would end rejected. */
export function takeWarnings(offer: Pick<WorkOffer, "deliveryPeriod">, now: number, action: ActionFacts): TakeWarning[] {
  const warnings: TakeWarning[] = [];
  if (!action.active) warnings.push({ kind: "inactiveAction" });
  if (now < action.nextAllowed) {
    warnings.push({ kind: "cooldown", until: action.nextAllowed, pastDeadline: action.nextAllowed > now + offer.deliveryPeriod });
  }
  if (action.openEngagements >= action.maxConcurrent) warnings.push({ kind: "openLimit", open: action.openEngagements, max: action.maxConcurrent });
  const available = action.eligibleVerifiers - (action.isVerifier ? 1 : 0);
  if (available < action.panelSize) warnings.push({ kind: "fewVerifiers", needed: action.panelSize, available });
  return warnings;
}
