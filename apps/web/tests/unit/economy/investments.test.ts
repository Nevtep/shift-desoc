import { describe, expect, it } from "vitest";

import { metadataToBytes, planInvest, totalsByCohort, type InvestmentDto } from "../../../lib/economy/investments";

const row = (over: Partial<InvestmentDto>): InvestmentDto => ({
  id: "1:1", communityId: 1, cohortId: 1, tokenId: "1", investor: "0xAa", amount: "10", txHash: "0x", blockNumber: "1", issuedAt: "", endedAt: null, ...over,
});

describe("investment helpers", () => {
  it("sums the invested amount per cohort, optionally for one investor (case-insensitive)", () => {
    const items = [row({}), row({ tokenId: "2", amount: "5" }), row({ tokenId: "3", cohortId: 2, investor: "0xbb", amount: "7" })];
    expect(totalsByCohort(items)).toEqual([{ cohortId: 1, amount: 15n, tokens: 2 }, { cohortId: 2, amount: 7n, tokens: 1 }]);
    expect(totalsByCohort(items, "0xAA")).toEqual([{ cohortId: 1, amount: 15n, tokens: 2 }]);
  });

  it("sums uint128-sized amounts without losing precision", () => {
    expect(totalsByCohort([row({ amount: "90071992547409931" }), row({ tokenId: "2", amount: "1" })])[0].amount).toBe(90071992547409932n);
  });

  it("encodes metadata as bytes", () => {
    expect(metadataToBytes("  ")).toBe("0x");
    expect(metadataToBytes("a")).toBe("0x61");
  });
});

describe("planInvest (SHI-333 rounds)", () => {
  const ready = { amount: 5_000_000n, balance: 9_000_000n, allowance: 0n, walletConnected: true, paused: false, round: { open: true, remaining: 10_000_000n } };

  it("needs one approval, then the single invest call", () => {
    expect(planInvest(ready)).toEqual({ needsApproval: true, blocked: null });
    expect(planInvest({ ...ready, allowance: 5_000_000n }).needsApproval).toBe(false);
  });

  it("blocks with a typed reason", () => {
    expect(planInvest({ ...ready, walletConnected: false }).blocked).toBe("wallet-disconnected");
    expect(planInvest({ ...ready, round: null }).blocked).toBe("loading");
    expect(planInvest({ ...ready, amount: null }).blocked).toBe("amount");
    expect(planInvest({ ...ready, paused: true }).blocked).toBe("paused");
    expect(planInvest({ ...ready, round: { open: false, remaining: 10n } }).blocked).toBe("round-closed");
    expect(planInvest({ ...ready, round: { open: true, remaining: 4_999_999n } }).blocked).toBe("above-target");
    expect(planInvest({ ...ready, balance: 4_999_999n }).blocked).toBe("insufficient-usdc");
    expect(planInvest({ ...ready, balance: 5_000_000n }).blocked).toBeNull();
  });
});
