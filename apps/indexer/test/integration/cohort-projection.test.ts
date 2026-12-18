import { describe, expect, it } from "vitest";

import {
  buildCohortId,
  collectingBpsOf,
  milestoneStatusLabel,
  owedTotalOf,
  reduceCohort,
  reservedBpsOf,
  roiProgressBpsOf,
  type CohortState,
} from "../../src/economy/cohorts";

const base = { blockNumber: 10n, txHash: "0x1" };

const created = (over: Partial<{ shareBps: number; targetAmount: bigint; minAmount: bigint; targetRoiBps: number }> = {}) =>
  reduceCohort(null, {
    kind: "created",
    communityId: 1,
    cohortId: 2,
    projectId: 5n,
    manager: "0xm",
    shareBps: 2000,
    targetRoiBps: 15000,
    targetAmount: 1000n,
    minAmount: 400n,
    termsHash: "0xabc",
    ...over,
    ...base,
  });

describe("cohort projection (SHI-333)", () => {
  it("builds a community-scoped id", () => {
    expect(buildCohortId(3, 7)).toBe("3:7");
  });

  it("an open round reserves its whole share and collects nothing", () => {
    const c = created();
    expect(c).toMatchObject({ status: "OPEN", projectId: 5n, reservedBps: 2000, collectingBps: 0, raised: 0n });
  });

  it("a round that raised half its target reserves half its share at close and collects only on what was released", () => {
    let c = created();
    c = reduceCohort(c, { kind: "invested", amount: 300n, newInvestor: true, ...base });
    c = reduceCohort(c, { kind: "invested", amount: 200n, newInvestor: false, ...base });
    expect(c.investors).toBe(1);
    c = reduceCohort(c, { kind: "closed", raised: 500n, ...base });
    expect(c).toMatchObject({ status: "COLLECTING", reservedBps: 1000, collectingBps: 0 });
    c = reduceCohort(c, { kind: "released", releasedTotal: 250n, ...base });
    expect(c).toMatchObject({ released: 250n, collectingBps: 500, reservedBps: 1000 });
  });

  it("stopped releases shrink the reservation to what was released", () => {
    let c = created();
    c = reduceCohort(c, { kind: "invested", amount: 1000n, newInvestor: true, ...base });
    c = reduceCohort(c, { kind: "closed", raised: 1000n, ...base });
    c = reduceCohort(c, { kind: "released", releasedTotal: 400n, ...base });
    c = reduceCohort(c, { kind: "stopped", releasedTotal: 400n, ...base });
    expect(c).toMatchObject({ releasesStopped: true, reservedBps: 800, collectingBps: 800 });
    // Owed at the return target on the money kept: 400 * 1.5 = 600.
    expect(owedTotalOf(c)).toBe(600n);
  });

  it("payment and completion end the cohort and free its share", () => {
    let c = created({ targetRoiBps: 10000 });
    c = reduceCohort(c, { kind: "invested", amount: 1000n, newInvestor: true, ...base });
    c = reduceCohort(c, { kind: "closed", raised: 1000n, ...base });
    c = reduceCohort(c, { kind: "released", releasedTotal: 1000n, ...base });
    c = reduceCohort(c, { kind: "paid", recoveredTotal: 600n, ...base });
    expect(roiProgressBpsOf(c)).toBe(6000);
    expect(c.lastEventName).toBe("CohortPaid");
    c = reduceCohort(c, { kind: "completed", recoveredTotal: 1000n, ...base });
    expect(c).toMatchObject({ status: "ENDED", recovered: 1000n, reservedBps: 0, collectingBps: 0 });
    expect(owedTotalOf(c)).toBe(0n);
  });

  it("a failed round frees the whole reservation", () => {
    const c = reduceCohort(created(), { kind: "failed", raised: 100n, ...base });
    expect(c).toMatchObject({ status: "FAILED", raised: 100n, reservedBps: 0 });
  });

  it("share helpers follow the contract formulas", () => {
    const c = { status: "COLLECTING", shareBps: 3000, targetAmount: 900n, raised: 600n, released: 300n, releasesStopped: false } as CohortState;
    expect(reservedBpsOf(c)).toBe(2000);
    expect(collectingBpsOf(c)).toBe(1000);
  });

  it("maps the milestone status enum", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(milestoneStatusLabel)).toEqual(["NONE", "SUBMITTED", "OBJECTED", "DISPUTED", "MET", "NOT_MET", "LATE"]);
  });

  it("rejects events before creation", () => {
    expect(() => reduceCohort(null, { kind: "invested", amount: 1n, newInvestor: true, ...base })).toThrow(/out of order/);
  });
});
