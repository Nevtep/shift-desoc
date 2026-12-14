import { describe, expect, it } from "vitest";

import {
  buildCommitmentId,
  buildMilestoneId,
  buildPlanId,
  reduceCommitment,
  reduceMilestone,
  reducePlan,
  type PlanState,
} from "../../src/economy/capital-plans";

const created = (): PlanState =>
  reducePlan(null, { kind: "created", communityId: 7, planId: 1, termsHash: "0xabc", tranches: 3, cohortIds: [4, 5, 6] });

describe("capital plan lifecycle (SHI-293)", () => {
  it("builds stable ids", () => {
    expect(buildPlanId(7, 1)).toBe("7:1");
    expect(buildMilestoneId(7, 1, 2)).toBe("7:1:2");
    expect(buildCommitmentId(7, 1, "0xAB")).toBe("7:1:0xab");
  });

  it("starts committing with nothing released", () => {
    const p = created();
    expect(p).toMatchObject({ status: "committing", totalCommit: 0n, investors: 0, releasedTranches: 0, releasedTotal: 0n });
  });

  it("closing the commitments activates the plan with the final totals", () => {
    const p = reducePlan(created(), { kind: "closed", totalCommit: 1000n, investors: 4 });
    expect(p).toMatchObject({ status: "active", totalCommit: 1000n, investors: 4 });
  });

  it("completes when every tranche was released", () => {
    let p = reducePlan(created(), { kind: "closed", totalCommit: 900n, investors: 2 });
    p = reducePlan(p, { kind: "released", tranche: 0, total: 300n });
    p = reducePlan(p, { kind: "released", tranche: 1, total: 300n });
    expect(p.status).toBe("active");
    p = reducePlan(p, { kind: "released", tranche: 2, total: 300n });
    expect(p).toMatchObject({ status: "completed", releasedTranches: 3, releasedTotal: 900n });
  });

  it("refund mode wins over active and a later release does not reopen it", () => {
    let p = reducePlan(created(), { kind: "closed", totalCommit: 900n, investors: 2 });
    p = reducePlan(p, { kind: "refundEnabled" });
    expect(p.status).toBe("refunding");
    p = reducePlan(p, { kind: "released", tranche: 0, total: 1n });
    expect(p.status).toBe("refunding");
  });

  it("rejects an event for a plan that was never created", () => {
    expect(() => reducePlan(null, { kind: "closed", totalCommit: 1n, investors: 1 })).toThrow();
  });
});

describe("commitments", () => {
  it("accumulates commits and refunds per investor", () => {
    let c = reduceCommitment(null, { kind: "committed", communityId: 7, planId: 1, investor: "0xAB", amount: 100n });
    c = reduceCommitment(c, { kind: "committed", communityId: 7, planId: 1, investor: "0xab", amount: 50n });
    expect(c).toMatchObject({ investor: "0xab", committed: 150n, refunded: 0n });
    c = reduceCommitment(c, { kind: "refunded", communityId: 7, planId: 1, investor: "0xab", amount: 90n });
    expect(c.refunded).toBe(90n);
  });
});

describe("milestones", () => {
  const submitted = () =>
    reduceMilestone(null, { kind: "submitted", communityId: 7, planId: 1, tranche: 1, evidenceHash: "0xe", windowEnd: 99n });

  it("tallies investor votes by weight and attestations", () => {
    let m = submitted();
    m = reduceMilestone(m, { kind: "voted", support: true, weight: 60n });
    m = reduceMilestone(m, { kind: "voted", support: false, weight: 10n });
    m = reduceMilestone(m, { kind: "attested", ok: true });
    expect(m).toMatchObject({ status: "submitted", votesFor: 60n, votesAgainst: 10n, attestedOk: 1, attestedRejected: 0 });
  });

  it("moves to validated, failed and released", () => {
    expect(reduceMilestone(submitted(), { kind: "validated" }).status).toBe("validated");
    expect(reduceMilestone(submitted(), { kind: "failed" }).status).toBe("failed");
    const m = reduceMilestone(reduceMilestone(submitted(), { kind: "validated" }), { kind: "released", total: 300n });
    expect(m).toMatchObject({ status: "released", releasedTotal: 300n });
  });

  it("tranche 0 has no milestone: a release creates it already released", () => {
    const m = reduceMilestone(null, { kind: "released", communityId: 7, planId: 1, tranche: 0, total: 300n });
    expect(m).toMatchObject({ tranche: 0, status: "released", releasedTotal: 300n, evidenceHash: null });
  });
});
