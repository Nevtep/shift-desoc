import { describe, expect, it } from "vitest";
import { keccak256, stringToHex } from "viem";

import investmentCohortManager from "../../../abis/InvestmentCohortManager.json" assert { type: "json" };
import {
  ARBITRATION_REQUEST_PERIOD,
  buildRoundTerms,
  canCloseRound,
  formatCohortAmount,
  formatPercent,
  milestoneActions,
  objectionMajority,
  pendingMilestone,
  roundProgress,
  toContentHash,
  withdrawableAmount,
  type CohortDto,
  type MilestoneDto,
  type RoundDto,
  type RoundForm,
} from "../../../lib/economy/cohorts";

const cohort = (over: Partial<CohortDto> = {}): CohortDto => ({
  id: "1:2",
  communityId: 1,
  cohortId: 2,
  projectId: "0",
  manager: "0xm",
  shareBps: 1000,
  targetRoiBps: 15000,
  targetAmount: "1000",
  minAmount: "400",
  termsHash: "0xt",
  status: "OPEN",
  raised: "500",
  released: "0",
  recovered: "0",
  releasesStopped: false,
  reservedBps: 1000,
  collectingBps: 0,
  investors: 2,
  owedTotal: "0",
  roiProgressBps: 0,
  createdAt: "",
  updatedAt: "",
  ...over,
});

const round = (over: Partial<RoundDto> = {}): RoundDto => ({
  id: "1:2",
  communityId: 1,
  cohortId: 2,
  manager: "0xm",
  termsHash: "0xt",
  documentHash: "0xd",
  deadline: "1000",
  objectionWindow: "100",
  tranches: 3,
  trancheBps: [5000, 3000, 2000],
  arbitrator: "0xa",
  releasedTranches: 0,
  releasedTotal: "0",
  withdrawnTotal: "0",
  refundOpen: false,
  treasury: null,
  ...over,
});

const milestone = (over: Partial<MilestoneDto> = {}): MilestoneDto => ({
  id: "1:2:1",
  communityId: 1,
  cohortId: 2,
  tranche: 1,
  milestoneHash: "0xh",
  dueDate: "2000",
  status: "NONE",
  evidenceHash: null,
  windowEnd: null,
  objectedWeight: "0",
  objectors: 0,
  objectedAt: null,
  disputedAt: null,
  disputeId: null,
  ruling: null,
  releasedAmount: null,
  objections: [],
  ...over,
});

describe("round helpers (SHI-333)", () => {
  it("hashes free text and keeps a bytes32 as is", () => {
    const hash = `0x${"ab".repeat(32)}`;
    expect(toContentHash(hash)).toBe(hash);
    expect(toContentHash(" terms v1 ")).toBe(keccak256(stringToHex("terms v1")));
    expect(() => toContentHash("  ")).toThrow();
  });

  it("formats basis points as a percentage and base units with the token decimals", () => {
    expect(formatPercent(15000)).toBe("150%");
    expect(formatPercent(1250)).toBe("12.5%");
    expect(formatCohortAmount("1500000", 6)).toBe("1.5");
    expect(formatCohortAmount("1500000", null)).toBe("1500000");
  });

  it("measures progress against the target and the minimum", () => {
    expect(roundProgress(cohort())).toEqual({ raisedBps: 5000, minReached: true, targetReached: false });
    expect(roundProgress(cohort({ raised: "1000" })).targetReached).toBe(true);
    expect(roundProgress(cohort({ raised: "100" })).minReached).toBe(false);
  });

  it("S14: anyone closes an open round once the target is reached or the deadline passed", () => {
    expect(canCloseRound(cohort(), round(), 1000)).toBe(false);
    expect(canCloseRound(cohort(), round(), 1001)).toBe(true);
    expect(canCloseRound(cohort({ raised: "1000" }), round(), 10)).toBe(true);
    expect(canCloseRound(cohort({ status: "COLLECTING" }), round(), 5000)).toBe(false);
  });

  it("S12/S17: a failed round returns everything; an open refund returns the unreleased part; otherwise nothing", () => {
    const me = { invested: "100", withdrawn: null };
    expect(withdrawableAmount(cohort({ status: "FAILED" }), round(), me)).toBe(100n);
    expect(withdrawableAmount(cohort({ status: "COLLECTING", raised: "1000" }), round({ refundOpen: true, releasedTotal: "500" }), me)).toBe(50n);
    expect(withdrawableAmount(cohort({ status: "COLLECTING" }), round(), me)).toBeNull();
    expect(withdrawableAmount(cohort({ status: "FAILED" }), round(), { invested: "100", withdrawn: "100" })).toBeNull();
  });

  it("the pending milestone is the one that releases the next tranche, while releases go on", () => {
    const ms = [milestone(), milestone({ id: "1:2:2", tranche: 2 })];
    expect(pendingMilestone(round(), ms)).toBeNull();
    expect(pendingMilestone(round({ releasedTranches: 1 }), ms)?.tranche).toBe(1);
    expect(pendingMilestone(round({ releasedTranches: 3 }), ms)).toBeNull();
    expect(pendingMilestone(round({ releasedTranches: 1, refundOpen: true }), ms)).toBeNull();
  });

  it.each([["previous", 30], ["current", 90]])("SHI-337: a dispute ends after the time the round's own manager gives the jury (%s manager, %i days)", (_name, days) => {
    const timeout = days * 86_400;
    const disputed = milestone({ status: "DISPUTED", disputedAt: "200" });
    expect(milestoneActions(disputed, 200 + timeout, timeout).finalize).toBe(false);
    expect(milestoneActions(disputed, 201 + timeout, timeout).finalize).toBe(true);
    // Not read yet: nothing is claimed.
    expect(milestoneActions(disputed, 201 + timeout, null).finalize).toBe(false);
    // Both managers give the objectors 30 days to ask for the jury.
    const objected = milestone({ status: "OBJECTED", objectedAt: "200" });
    expect(milestoneActions(objected, 200 + 30 * 86_400, timeout)).toMatchObject({ requestArbitration: true, finalize: false });
    expect(milestoneActions(objected, 201 + 30 * 86_400, timeout)).toMatchObject({ requestArbitration: false, finalize: true });
  });

  it("S17/S18: offers each milestone action only while the contract accepts it", () => {
    expect(milestoneActions(milestone(), 2000, null)).toMatchObject({ submit: true, finalize: false });
    expect(milestoneActions(milestone(), 2001, null)).toMatchObject({ submit: false, finalize: true });
    const submitted = milestone({ status: "SUBMITTED", windowEnd: "1500" });
    expect(milestoneActions(submitted, 1500, null)).toMatchObject({ object: true, finalize: false });
    expect(milestoneActions(submitted, 1501, null)).toMatchObject({ object: false, finalize: true });
    const objected = milestone({ status: "OBJECTED", objectedAt: "100" });
    expect(milestoneActions(objected, 100 + ARBITRATION_REQUEST_PERIOD, null)).toMatchObject({ requestArbitration: true, finalize: false });
    expect(milestoneActions(objected, 101 + ARBITRATION_REQUEST_PERIOD, null)).toMatchObject({ requestArbitration: false, finalize: true });
    expect(ARBITRATION_REQUEST_PERIOD).toBe(30 * 86_400);
    expect(milestoneActions(milestone({ status: "MET" }), 5000, null)).toEqual({ submit: false, object: false, requestArbitration: false, finalize: false });
  });

  it("a cohort majority is more than half of what was raised", () => {
    expect(objectionMajority("500", "1000")).toBe(false);
    expect(objectionMajority("501", "1000")).toBe(true);
  });
});

describe("buildRoundTerms (createRound)", () => {
  const form = (over: Partial<RoundForm> = {}): RoundForm => ({
    projectId: "0",
    sharePercent: "10",
    recoveryPercent: "150",
    targetAmount: "1000",
    minAmount: "400",
    deadline: "2027-01-01",
    objectionWindowDays: "7",
    document: "terms v1",
    tranchePercents: "50, 30, 20",
    dueDates: "2027-02-01, 2027-03-01",
    milestones: "Coop built; First sale",
    ...over,
  });
  const day = (d: string) => BigInt(Date.parse(`${d}T00:00:00Z`) / 1000);

  it("builds the RoundTerms struct the ABI expects, amounts in token units", () => {
    const terms = buildRoundTerms(form(), 6);
    expect(terms).toEqual({
      projectId: 0n,
      shareBps: 1000,
      targetRoiBps: 15000,
      targetAmount: 1_000_000_000n,
      minAmount: 400_000_000n,
      deadline: day("2027-01-01"),
      objectionWindow: 7n * 86_400n,
      documentHash: keccak256(stringToHex("terms v1")),
      trancheBps: [5000, 3000, 2000],
      dueDates: [day("2027-02-01"), day("2027-03-01")],
      milestoneHashes: [keccak256(stringToHex("Coop built")), keccak256(stringToHex("First sale"))],
    });
    const struct = (investmentCohortManager.abi as Array<{ name?: string; inputs?: Array<{ components?: Array<{ name: string }> }> }>).find((i) => i.name === "createRound")!;
    expect(struct.inputs![0].components!.map((c) => c.name)).toEqual(Object.keys(terms));
  });

  it("S13: a direct investment is one 100% tranche with no milestones", () => {
    const terms = buildRoundTerms(form({ tranchePercents: "100", dueDates: "", milestones: "" }), 6);
    expect(terms.trancheBps).toEqual([10000]);
    expect(terms.dueDates).toEqual([]);
    expect(terms.milestoneHashes).toEqual([]);
  });

  it.each([
    [{ projectId: "x" }, "invalid-project"],
    [{ sharePercent: "0" }, "invalid-share"],
    [{ recoveryPercent: "99" }, "invalid-recovery"],
    [{ targetAmount: "0" }, "invalid-amount"],
    [{ minAmount: "0" }, "invalid-minimum"],
    [{ minAmount: "" }, "invalid-minimum"],
    [{ minAmount: "2000" }, "min-above-target"],
    [{ deadline: "soon" }, "invalid-deadline"],
    [{ objectionWindowDays: "0" }, "invalid-window"],
    [{ document: " " }, "missing-document"],
    [{ tranchePercents: "50, 40" }, "tranches-sum"],
    [{ tranchePercents: "50, 0, 50" }, "invalid-tranches"],
    [{ dueDates: "2027-02-01" }, "due-dates-count"],
    [{ dueDates: "2027-03-01, 2027-02-01" }, "due-dates-order"],
    [{ dueDates: "2026-12-01, 2027-02-01" }, "due-dates-order"],
    [{ milestones: "Only one" }, "milestones-count"],
  ])("rejects %o", (over, code) => {
    expect(() => buildRoundTerms(form(over), 6)).toThrow(code);
  });

  it("requires a minimum that funds every part before the last (createRound rejects a zero tranche)", () => {
    const twoParts = { tranchePercents: "50, 50", dueDates: "2027-02-01", milestones: "Coop built" };
    // 1 base unit * 50% rounds to 0: the first part would release nothing if the round closed at the minimum
    expect(() => buildRoundTerms(form({ ...twoParts, minAmount: "0.000001" }), 6)).toThrow("minimum-too-small");
    expect(buildRoundTerms(form({ ...twoParts, minAmount: "0.000002" }), 6).minAmount).toBe(2n);
    // The last part takes the remainder, so it is never checked
    expect(buildRoundTerms(form({ tranchePercents: "99.99, 0.01", dueDates: "2027-02-01", milestones: "Coop built", minAmount: "0.0001" }), 6).minAmount).toBe(100n);
    expect(() => buildRoundTerms(form({ minAmount: "1" }), null)).toThrow("minimum-too-small");
  });
});
