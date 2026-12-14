import { describe, expect, it } from "vitest";

import { describeOrderPayment, disputeDeadline, formatOfferPrice, orderActions, disputeFeeOwed } from "../../../lib/commerce/marketplace";

describe("marketplace helpers (single payment token: the community token)", () => {
  it("formats an offer price with the on-chain token decimals, never a hard-coded 6", () => {
    expect(formatOfferPrice(1_500_000n, 6)).toBe("1.5");
    expect(formatOfferPrice(1_500_000_000_000_000_000n, 18)).toBe("1.5");
    expect(formatOfferPrice(100n, 0)).toBe("100");
  });

  it("flags legacy orders paid with another token without breaking", () => {
    expect(describeOrderPayment("0xAA", "0xaa")).toBe("community-token");
    expect(describeOrderPayment("0xBB", "0xaa")).toBe("legacy");
    expect(describeOrderPayment("0xBB", undefined)).toBe("unknown");
  });

  it("computes the dispute deadline from fulfilledAt (3 days)", () => {
    expect(disputeDeadline(1000)).toBe(1000 + 3 * 24 * 3600);
  });

  it("derives allowed order actions by role and state", () => {
    const base = { isBuyer: false, isSeller: false, isConnected: true, canOpenDispute: false, canSettle: false, canClaimPolicyRefund: false };
    expect(orderActions({ ...base, status: "escrowed", isSeller: true })).toEqual(["fulfill"]);
    expect(orderActions({ ...base, status: "fulfilled", isBuyer: true, canOpenDispute: true })).toEqual(["dispute"]);
    expect(orderActions({ ...base, status: "settled", isBuyer: true })).toEqual([]);
  });

  it("lets any connected wallet settle once the window passed (settleOrder is permissionless)", () => {
    const base = { status: "fulfilled" as const, isBuyer: false, isSeller: false, canOpenDispute: false, canSettle: true, canClaimPolicyRefund: false };
    expect(orderActions({ ...base, isConnected: true })).toEqual(["settle"]);
    expect(orderActions({ ...base, isConnected: true, isSeller: true })).toEqual(["settle"]);
    expect(orderActions({ ...base, isConnected: false })).toEqual([]);
    expect(orderActions({ ...base, isConnected: true, canSettle: false })).toEqual([]);
  });

  it("offers claimPolicyRefund to the buyer (the only remedy without an arbitrator) and hides dispute when there is none", () => {
    const base = { status: "fulfilled" as const, isBuyer: true, isSeller: false, isConnected: true, canOpenDispute: true, canSettle: false, canClaimPolicyRefund: true };
    expect(orderActions({ ...base, hasArbitrator: true })).toEqual(["dispute", "claimPolicyRefund"]);
    expect(orderActions({ ...base, hasArbitrator: false })).toEqual(["claimPolicyRefund"]);
    expect(orderActions({ ...base, isBuyer: false })).toEqual([]);
    expect(orderActions({ ...base, canClaimPolicyRefund: false })).toEqual(["dispute"]);
  });

  it("computes the arbitration fee the buyer must send per FeePayer policy", () => {
    expect(disputeFeeOwed({ feePayer: 0, buyerFeeShareBps: 0, cost: 1000n })).toBe(1000n);
    expect(disputeFeeOwed({ feePayer: 1, buyerFeeShareBps: 0, cost: 1000n })).toBe(0n);
    expect(disputeFeeOwed({ feePayer: 2, buyerFeeShareBps: 2500, cost: 1000n })).toBe(250n);
  });
});
