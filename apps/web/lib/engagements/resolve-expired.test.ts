import { describe, expect, it } from "vitest";

import type { ChainEngagement } from "./chain-state";
import { formatResolveExpiredError, isResolvableExpired } from "./resolve-expired";

const chain = (over: Partial<ChainEngagement> = {}): ChainEngagement => ({
  valuableActionId: 1,
  participant: "0xP",
  evidenceCid: "cid",
  status: "PENDING",
  createdAt: new Date(1_000_000),
  verifyDeadline: new Date(2_000_000),
  jurors: [],
  approvals: 0,
  rejections: 0,
  resolved: false,
  ...over
});

describe("isResolvableExpired", () => {
  it("is true for a PENDING engagement strictly past its deadline", () => {
    expect(isResolvableExpired("PENDING", chain(), 2_000_001)).toBe(true);
  });

  it("is false at or before the deadline (contract requires block.timestamp > verifyDeadline)", () => {
    expect(isResolvableExpired("PENDING", chain(), 2_000_000)).toBe(false);
    expect(isResolvableExpired("PENDING", chain(), 1_500_000)).toBe(false);
  });

  it.each(["APPROVED", "REJECTED", "REVOKED"])("is false when the indexed status is %s", (status) => {
    expect(isResolvableExpired(status, chain(), 3_000_000)).toBe(false);
  });

  it("is false when the chain already resolved it, even if the projection is stale", () => {
    expect(isResolvableExpired("PENDING", chain({ status: "REJECTED", resolved: true }), 3_000_000)).toBe(false);
  });

  it("is false without a chain read (deadline unknown) or with an unset deadline", () => {
    expect(isResolvableExpired("PENDING", null, 3_000_000)).toBe(false);
    expect(isResolvableExpired("PENDING", chain({ verifyDeadline: new Date(0) }), 3_000_000)).toBe(false);
  });
});

describe("formatResolveExpiredError", () => {
  it("explains the contract revert reasons in plain language", () => {
    expect(formatResolveExpiredError(new Error("execution reverted: Verification deadline not reached"))).toMatch(
      /verification window has not ended/i
    );
    expect(formatResolveExpiredError(new Error('reverted with reason string "Engagement not pending"'))).toMatch(
      /no longer pending/i
    );
    expect(formatResolveExpiredError(new Error("Engagement already resolved"))).toMatch(/already resolved/i);
  });

  it("prefers viem's shortMessage and strips the execution reverted prefix", () => {
    const err = Object.assign(new Error("long details"), { shortMessage: "execution reverted: Something odd" });
    expect(formatResolveExpiredError(err)).toBe("Something odd");
  });

  it("recognises a rejected wallet prompt", () => {
    expect(formatResolveExpiredError(new Error("User rejected the request."))).toMatch(/cancelled in the wallet/i);
  });
});
