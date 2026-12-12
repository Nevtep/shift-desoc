import { describe, expect, it } from "vitest";

import { buildCohortId, reduceCohort } from "../../src/economy/cohorts";

const base = { blockNumber: 10n, txHash: "0x1" };

describe("cohort projection", () => {
  it("builds a community-scoped id", () => {
    expect(buildCohortId(3, 7)).toBe("3:7");
  });

  it("creates then accumulates investment and recovery", () => {
    const created = reduceCohort(null, {
      kind: "created",
      communityId: 1,
      cohortId: 2,
      targetRoiBps: 15000,
      priorityWeight: 2,
      termsHash: "0xabc",
      ...base,
    });
    expect(created.active).toBe(false);
    const invested = reduceCohort(created, { kind: "invested", amount: 100n, ...base });
    const paid = reduceCohort(invested, { kind: "paid", amount: 40n, recoveredTotal: 40n, ...base });
    expect(paid.investedTotal).toBe(100n);
    expect(paid.recoveredTotal).toBe(40n);
    expect(paid.lastEventName).toBe("CohortPaid");
  });

  it("completion deactivates, activation toggles", () => {
    const created = reduceCohort(null, {
      kind: "created",
      communityId: 1,
      cohortId: 2,
      targetRoiBps: 10000,
      priorityWeight: 1,
      termsHash: "0xabc",
      ...base,
    });
    const activated = reduceCohort(created, { kind: "activation", active: true, ...base });
    expect(activated.active).toBe(true);
    const done = reduceCohort(activated, { kind: "completed", recoveredTotal: 100n, ...base });
    expect(done.active).toBe(false);
    expect(done.completed).toBe(true);
    expect(done.recoveredTotal).toBe(100n);
  });

  it("rejects events before creation", () => {
    expect(() => reduceCohort(null, { kind: "invested", amount: 1n, ...base })).toThrow(/out of order/);
  });
});
