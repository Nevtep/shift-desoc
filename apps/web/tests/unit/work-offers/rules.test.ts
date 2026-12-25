import { describe, expect, it } from "vitest";

import { OFFER_STATUSES, type OfferStatus } from "../../../lib/work-offers/offer";
import {
  availableActions,
  managerToken,
  nextSteps,
  takeBlockers,
  takeWarnings,
  type ManagerCall,
  type OfferAction,
} from "../../../lib/work-offers/rules";
import { DAY, FUNDER, NOW, OTHER, SAFE, TIMEOUT, WORKER, facts, offerIn, viewer } from "./helpers";

const ALL_CALLS: ManagerCall[] = ["chooseWorker", "accept", "object", "submitEvidence", "cancel"];
const permits = (token: bigint) => Object.fromEntries(ALL_CALLS.map((c) => [c, token]));
const sorted = (a: readonly string[]) => [...a].sort();

/** Who sees what while every deadline is ahead, for an offer a member paid for. */
const IN_TIME: Record<OfferStatus, { funder: OfferAction[]; worker: OfferAction[]; member: OfferAction[] }> = {
  NONE: { funder: [], worker: [], member: [] },
  OPEN: { funder: ["chooseWorker", "cancel"], worker: ["take"], member: ["take"] },
  TAKEN: { funder: [], worker: ["deliver", "giveBack"], member: [] },
  DELIVERED: { funder: [], worker: [], member: [] },
  REVIEW: { funder: ["accept", "object"], worker: [], member: [] },
  REJECTED: { funder: [], worker: ["disputeRejection"], member: [] },
  DISPUTED: { funder: ["submitEvidence"], worker: ["submitEvidence"], member: [] },
  RULED_WORKER: { funder: ["settle"], worker: ["settle"], member: ["settle"] },
  RULED_FUNDER: { funder: ["settle"], worker: ["settle"], member: ["settle"] },
  PAID: { funder: [], worker: [], member: [] },
  REFUNDED: { funder: [], worker: [], member: [] },
};

/** The same once the deadline, the review or the arbitrator's time passed. */
const LATE: Record<OfferStatus, { funder: OfferAction[]; worker: OfferAction[]; member: OfferAction[] }> = {
  ...IN_TIME,
  TAKEN: { funder: ["reopen", "cancel"], worker: ["giveBack", "reopen"], member: ["reopen"] },
  REVIEW: { funder: ["accept", "settle"], worker: ["settle"], member: ["settle"] },
  REJECTED: { funder: ["reopen", "cancel"], worker: ["reopen"], member: ["reopen"] },
  DISPUTED: { funder: ["submitEvidence", "settle"], worker: ["submitEvidence", "settle"], member: ["settle"] },
};

describe("availableActions, an offer paid by a member", () => {
  const roles = { funder: viewer(FUNDER), worker: viewer(WORKER), member: viewer(OTHER) };
  for (const status of OFFER_STATUSES) {
    for (const role of ["funder", "worker", "member"] as const) {
      it(`${status} in time, ${role}`, () => {
        expect(sorted(availableActions(offerIn(status), facts(roles[role])))).toEqual(sorted(IN_TIME[status][role]));
      });
      it(`${status} late, ${role}`, () => {
        const late = offerIn(status, {
          ...(status === "TAKEN" ? { deadline: NOW - 1 } : {}),
          ...(["REVIEW", "REJECTED"].includes(status) ? { reviewEnds: NOW - 1 } : {}),
          ...(status === "DISPUTED" ? { disputedAt: NOW - TIMEOUT - 1 } : {}),
        });
        expect(sorted(availableActions(late, facts(roles[role])))).toEqual(sorted(LATE[status][role]));
      });
    }
    it(`${status}, nobody connected: no actions`, () => {
      expect(availableActions(offerIn(status), facts(null))).toEqual([]);
    });
  }

  it("the last second still belongs to whoever has the deadline, as in the contract", () => {
    const taken = offerIn("TAKEN", { deadline: NOW });
    expect(availableActions(taken, facts(roles.worker))).toContain("deliver");
    expect(availableActions(taken, facts(roles.member))).toEqual([]);
    const review = offerIn("REVIEW", { reviewEnds: NOW });
    expect(availableActions(review, facts(roles.funder))).toContain("object");
    expect(availableActions(review, facts(roles.member))).toEqual([]);
    const disputed = offerIn("DISPUTED", { disputedAt: NOW - TIMEOUT });
    expect(availableActions(disputed, facts(roles.member))).toEqual([]);
  });

  it("anyone starts the review, only once the jury's decision is final", () => {
    const offer = offerIn("DELIVERED");
    expect(availableActions(offer, facts(roles.member, { jury: { phase: "final", approved: true } }))).toEqual(["startReview"]);
    for (const phase of ["drawing", "voting", "appealOpen", "appealed", "unknown"] as const) {
      expect(availableActions(offer, facts(roles.member, { jury: { phase } }))).toEqual([]);
    }
    expect(availableActions(offer, facts(roles.member, { jury: { phase: "expired", noJury: true } }))).toEqual([]);
  });

  it("a pause stops taking and nothing else", () => {
    expect(availableActions(offerIn("OPEN"), facts(roles.member, { paused: true }))).toEqual([]);
    expect(availableActions(offerIn("OPEN"), facts(roles.funder, { paused: true }))).toEqual(["chooseWorker", "cancel"]);
    expect(availableActions(offerIn("TAKEN"), facts(roles.worker, { paused: true }))).toEqual(["deliver", "giveBack"]);
  });

  it("the funder who is not a member anymore still manages the offer", () => {
    expect(availableActions(offerIn("OPEN"), facts(viewer(FUNDER, { isMember: false })))).toEqual(["chooseWorker", "cancel"]);
  });

  it("a position does not manage a member's offer", () => {
    expect(availableActions(offerIn("REVIEW"), facts(viewer(OTHER, { permits: permits(9n) })))).toEqual([]);
  });
});

describe("availableActions, an offer paid by the treasury", () => {
  const treasury = (status: OfferStatus, over = {}) => offerIn(status, { fromTreasury: true, funder: SAFE, ...over });

  it("a position or the authority manages it, each call by its own permission", () => {
    const manager = facts(viewer(OTHER, { permits: permits(9n) }));
    expect(sorted(availableActions(treasury("OPEN"), manager))).toEqual(["cancel", "chooseWorker", "take"]);
    expect(availableActions(treasury("REVIEW"), manager)).toEqual(["accept", "object"]);
    expect(availableActions(treasury("DISPUTED"), manager)).toEqual(["submitEvidence"]);
    expect(availableActions(treasury("REVIEW"), facts(viewer(OTHER, { permits: { object: 9n } })))).toEqual(["object"]);
    expect(availableActions(treasury("REVIEW"), facts(viewer(OTHER)))).toEqual([]);
  });

  it("whoever did the work cannot decide about it, even with a permission", () => {
    const self = facts(viewer(WORKER, { permits: permits(9n) }));
    expect(availableActions(treasury("REVIEW"), self)).toEqual([]);
    expect(sorted(availableActions(treasury("TAKEN", { deadline: NOW - 1 }), self))).toEqual(["giveBack", "reopen"]);
    expect(availableActions(treasury("DISPUTED"), self)).toEqual(["submitEvidence"]); // as the worker
  });

  it("acts with the position that has the permission, 0 as the authority, 0 for a member's own offer", () => {
    expect(managerToken(treasury("REVIEW"), viewer(OTHER, { permits: { accept: 9n } }), "accept")).toBe(9n);
    expect(managerToken(treasury("REVIEW"), viewer(OTHER, { permits: { accept: 0n } }), "accept")).toBe(0n);
    expect(managerToken(treasury("REVIEW"), viewer(OTHER), "accept")).toBeNull();
    expect(managerToken(offerIn("REVIEW"), viewer(FUNDER), "accept")).toBe(0n);
    expect(managerToken(offerIn("REVIEW"), viewer(OTHER), "accept")).toBeNull();
  });
});

describe("takeBlockers", () => {
  const open = offerIn("OPEN");
  it("nothing stops a free member", () => {
    expect(takeBlockers(open, facts(viewer(OTHER)))).toEqual([]);
  });
  it.each([
    ["not a member", open, facts(viewer(OTHER, { isMember: false })), [{ reason: "notMember" }]],
    ["somebody else was chosen", offerIn("OPEN", { chosenWorker: WORKER }), facts(viewer(OTHER)), [{ reason: "notChosen", chosen: WORKER }]],
    ["already holds a task", open, facts(viewer(OTHER, { heldTask: 2n })), [{ reason: "holdsTask", offerId: 2n }]],
    ["gave it back", open, facts(viewer(OTHER, { cannotTakeAgain: true, refusal: "GAVE_BACK" })), [{ reason: "cannotTakeAgain", why: "GAVE_BACK" }]],
    ["missed it", open, facts(viewer(OTHER, { cannotTakeAgain: true, refusal: "MISSED_DEADLINE" })), [{ reason: "cannotTakeAgain", why: "MISSED_DEADLINE" }]],
    ["was rejected", open, facts(viewer(OTHER, { cannotTakeAgain: true, refusal: "REJECTED" })), [{ reason: "cannotTakeAgain", why: "REJECTED" }]],
    ["had it before, reason not indexed yet", open, facts(viewer(OTHER, { cannotTakeAgain: true })), [{ reason: "cannotTakeAgain", why: null }]],
    ["their own offer", open, facts(viewer(FUNDER)), [{ reason: "ownOffer" }]],
    ["paused", open, facts(viewer(OTHER), { paused: true }), [{ reason: "paused" }]],
    ["the community replaced its engagements", open, facts(viewer(OTHER), { engagementsReplaced: true }), [{ reason: "engagementsReplaced" }]],
  ] as const)("%s", (_name, offer, f, expected) => {
    expect(takeBlockers(offer, f)).toEqual(expected);
    expect(availableActions(offer, f)).not.toContain("take");
  });
  it("the chosen worker does not need to be a member", () => {
    const f = facts(viewer(WORKER, { isMember: false }));
    expect(takeBlockers(offerIn("OPEN", { chosenWorker: WORKER }), f)).toEqual([]);
  });
  it("compares addresses without case", () => {
    const chosen = WORKER.toUpperCase().replace("0X", "0x") as typeof WORKER;
    expect(takeBlockers(offerIn("OPEN", { chosenWorker: chosen }), facts(viewer(WORKER)))).toEqual([]);
  });
});

describe("takeWarnings", () => {
  const action = { active: true, nextAllowed: 0, openEngagements: 0, maxConcurrent: 2, panelSize: 3, eligibleVerifiers: 5, isVerifier: false };
  const offer = offerIn("OPEN");
  it("says nothing when the work can be submitted and judged", () => {
    expect(takeWarnings(offer, NOW, action)).toEqual([]);
  });
  it("warns about a cooldown, and says when it ends after the delivery limit", () => {
    expect(takeWarnings(offer, NOW, { ...action, nextAllowed: NOW + DAY })).toEqual([{ kind: "cooldown", until: NOW + DAY, pastDeadline: false }]);
    expect(takeWarnings(offer, NOW, { ...action, nextAllowed: NOW + 8 * DAY })).toEqual([{ kind: "cooldown", until: NOW + 8 * DAY, pastDeadline: true }]);
    expect(takeWarnings(offer, NOW, { ...action, nextAllowed: NOW })).toEqual([]);
  });
  it("warns about the limit of open engagements", () => {
    expect(takeWarnings(offer, NOW, { ...action, openEngagements: 2 })).toEqual([{ kind: "openLimit", open: 2, max: 2 }]);
  });
  it("warns when no jury can be drawn, not counting the worker as a juror", () => {
    expect(takeWarnings(offer, NOW, { ...action, eligibleVerifiers: 2 })).toEqual([{ kind: "fewVerifiers", needed: 3, available: 2 }]);
    expect(takeWarnings(offer, NOW, { ...action, eligibleVerifiers: 3, isVerifier: true })).toEqual([{ kind: "fewVerifiers", needed: 3, available: 2 }]);
    expect(takeWarnings(offer, NOW, { ...action, eligibleVerifiers: 3 })).toEqual([]);
  });
  it("warns when the action is not active", () => {
    expect(takeWarnings(offer, NOW, { ...action, active: false })).toEqual([{ kind: "inactiveAction" }]);
  });
});

describe("nextSteps: what comes next, until when and who", () => {
  const f = (over = {}) => facts(null, over);
  it("OPEN", () => {
    expect(nextSteps(offerIn("OPEN"), f())).toEqual([{ step: "take", who: "member" }]);
    expect(nextSteps(offerIn("OPEN", { chosenWorker: WORKER }), f())).toEqual([{ step: "take", who: "chosen" }]);
    expect(nextSteps(offerIn("OPEN", { chosenWorker: WORKER }), f({ chosenCannotTake: true }))).toEqual([{ step: "chooseAgain", who: "funder" }]);
    expect(nextSteps(offerIn("OPEN"), f({ engagementsReplaced: true }))).toEqual([{ step: "cancelReplaced", who: "funder" }]);
    expect(nextSteps(offerIn("OPEN"), f({ paused: true }))).toEqual([{ step: "unpause", who: "authority" }]);
  });
  it("TAKEN", () => {
    expect(nextSteps(offerIn("TAKEN"), f())).toEqual([
      { step: "deliver", who: "worker", until: NOW + DAY },
      { step: "reopen", who: "anyone", from: NOW + DAY },
    ]);
    expect(nextSteps(offerIn("TAKEN", { deadline: NOW - 1 }), f())).toEqual([
      { step: "reopen", who: "anyone" },
      { step: "cancel", who: "funder" },
    ]);
  });
  it("DELIVERED follows the jury", () => {
    const offer = offerIn("DELIVERED");
    expect(nextSteps(offer, f({ jury: { phase: "drawing", until: NOW + 9 } }))).toEqual([
      { step: "juryDraw", who: "jury", until: NOW + 9 },
      { step: "juryMissing", who: "anyone", from: NOW + 9 },
    ]);
    expect(nextSteps(offer, f())).toEqual([{ step: "juryVote", who: "jury", until: NOW + DAY }]);
    expect(nextSteps(offer, f({ jury: { phase: "expired", noJury: false } }))).toEqual([{ step: "juryExpired", who: "anyone" }]);
    expect(nextSteps(offer, f({ jury: { phase: "expired", noJury: true } }))).toEqual([{ step: "juryMissing", who: "anyone" }]);
    expect(nextSteps(offer, f({ jury: { phase: "appealOpen", until: NOW + 5 } }))).toEqual([
      { step: "appeal", who: "worker", until: NOW + 5 },
      { step: "startReview", who: "anyone", from: NOW + 5 },
    ]);
    expect(nextSteps(offer, f({ jury: { phase: "appealed" } }))).toEqual([{ step: "appealVote", who: "appealJury" }]);
    expect(nextSteps(offer, f({ jury: { phase: "final", approved: false } }))).toEqual([{ step: "startReview", who: "anyone" }]);
    expect(nextSteps(offer, f({ jury: { phase: "unknown" } }))).toEqual([{ step: "juryVote", who: "jury" }]);
  });
  it("REVIEW", () => {
    expect(nextSteps(offerIn("REVIEW"), f())).toEqual([
      { step: "acceptOrObject", who: "funder", until: NOW + DAY },
      { step: "settlePay", who: "anyone", from: NOW + DAY },
    ]);
    expect(nextSteps(offerIn("REVIEW", { reviewEnds: NOW - 1 }), f())).toEqual([{ step: "settlePay", who: "anyone" }]);
  });
  it("REJECTED", () => {
    expect(nextSteps(offerIn("REJECTED"), f())).toEqual([
      { step: "disputeRejection", who: "worker", until: NOW + DAY },
      { step: "reopen", who: "anyone", from: NOW + DAY },
    ]);
    expect(nextSteps(offerIn("REJECTED", { reviewEnds: NOW - 1 }), f())).toEqual([
      { step: "reopen", who: "anyone" },
      { step: "cancel", who: "funder" },
    ]);
  });
  it("DISPUTED: without a decision the jury's result stands", () => {
    const ends = NOW - DAY + TIMEOUT;
    expect(nextSteps(offerIn("DISPUTED"), f())).toEqual([
      { step: "ruling", who: "arbitrator", until: ends },
      { step: "settleSilent", who: "anyone", from: ends },
    ]);
    expect(nextSteps(offerIn("DISPUTED", { disputedAt: NOW - TIMEOUT - 1 }), f())).toEqual([{ step: "settleSilent", who: "anyone" }]);
  });
  it("ruled and closed", () => {
    expect(nextSteps(offerIn("RULED_WORKER"), f())).toEqual([{ step: "settlePay", who: "anyone" }]);
    expect(nextSteps(offerIn("RULED_FUNDER"), f())).toEqual([{ step: "settleRefund", who: "anyone" }]);
    for (const status of ["PAID", "REFUNDED", "NONE"] as const) expect(nextSteps(offerIn(status), f())).toEqual([]);
  });
});
