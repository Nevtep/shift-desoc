import { describe, expect, it } from "vitest";

import { investmentWeight, metadataToBytes, planInvest, previewInvestmentWeight, totalsByCohort, type InvestmentDto } from "../../../lib/economy/investments";

const row = (over: Partial<InvestmentDto>): InvestmentDto => ({
  id: "1:1", communityId: 1, cohortId: 1, tokenId: "1", investor: "0xAa", weight: 10, txHash: "0x", blockNumber: "1", issuedAt: "", ...over,
});

describe("investment weight exactness", () => {
  it("sums weightExact (a decimal string) when the JSON number lost precision", () => {
    const items = [
      row({ weight: 9007199254740992, weightExact: "9007199254740993" }),
      row({ tokenId: "2", weight: 1, weightExact: "1" }),
    ];
    expect(totalsByCohort(items)).toEqual([{ cohortId: 1, weight: 9007199254740994n, tokens: 2 }]);
    expect(investmentWeight(items[0]!)).toBe("9007199254740993");
  });
  it("falls back to weight when the indexer sends no weightExact", () => {
    expect(investmentWeight(row({ weight: "5" }))).toBe("5");
    expect(investmentWeight(row({ weight: 7 }))).toBe("7");
  });
});

describe("investment helpers", () => {
  it("sums weight per cohort, optionally for one investor (case-insensitive)", () => {
    const items = [row({}), row({ tokenId: "2", weight: "5" }), row({ tokenId: "3", cohortId: 2, investor: "0xbb", weight: 7 })];
    expect(totalsByCohort(items)).toEqual([{ cohortId: 1, weight: 15n, tokens: 2 }, { cohortId: 2, weight: 7n, tokens: 1 }]);
    expect(totalsByCohort(items, "0xAA")).toEqual([{ cohortId: 1, weight: 15n, tokens: 2 }]);
  });

  it("sums uint128-sized weights without losing precision", () => {
    expect(totalsByCohort([row({ weight: "90071992547409931" }), row({ tokenId: "2", weight: "1" })])[0].weight).toBe(90071992547409932n);
  });

  it("encodes metadata as bytes", () => {
    expect(metadataToBytes("  ")).toBe("0x");
    expect(metadataToBytes("a")).toBe("0x61");
  });

  it("previews the SBT weight: the deposited amount (SHI-289: weight == amount)", () => {
    expect(previewInvestmentWeight(2_500_000n)).toBe(2_500_000n);
  });
});

describe("planInvest (S5)", () => {
  const ready = { amount: 5_000_000n, balance: 9_000_000n, allowance: 0n, walletConnected: true, paused: false, cohort: { active: true, expired: false, staged: false } };

  it("needs one approval, then the single deposit; previews the weight", () => {
    expect(planInvest(ready)).toEqual({ needsApproval: true, weight: 5_000_000n, blocked: null });
    expect(planInvest({ ...ready, allowance: 5_000_000n }).needsApproval).toBe(false);
  });

  it("blocks with a typed reason", () => {
    expect(planInvest({ ...ready, walletConnected: false }).blocked).toBe("wallet-disconnected");
    expect(planInvest({ ...ready, cohort: null }).blocked).toBe("loading");
    expect(planInvest({ ...ready, amount: null }).blocked).toBe("amount");
    expect(planInvest({ ...ready, paused: true }).blocked).toBe("paused");
    expect(planInvest({ ...ready, cohort: { active: false, expired: false, staged: false } }).blocked).toBe("cohort-inactive");
    expect(planInvest({ ...ready, cohort: { active: true, expired: true, staged: false } }).blocked).toBe("cohort-expired");
    expect(planInvest({ ...ready, cohort: { active: true, expired: false, staged: true } }).blocked).toBe("staged-cohort");
    expect(planInvest({ ...ready, balance: 4_999_999n }).blocked).toBe("insufficient-usdc");
    expect(planInvest({ ...ready, balance: 5_000_000n }).blocked).toBeNull();
  });
});
