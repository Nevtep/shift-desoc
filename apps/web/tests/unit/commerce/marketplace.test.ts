import { describe, expect, it } from "vitest";

import { discountedPrice, disputeDeadline, orderActions, paymentOptions } from "../../../lib/commerce/marketplace";

const offer = { acceptCommunityToken: true, acceptStablecoin: true, communityTokenDiscountBps: 1000n, stablecoin: "0xS", basePrice: 200n };

describe("marketplace helpers", () => {
  it("applies the community token discount in bps", () => {
    expect(discountedPrice(200n, 1000n)).toBe(180n);
    expect(discountedPrice(200n, 0n)).toBe(200n);
  });

  it("lists payment options with the right price per token", () => {
    expect(paymentOptions(offer, "0xT")).toEqual([
      { token: "0xT", kind: "community-token", price: 180n },
      { token: "0xS", kind: "stablecoin", price: 200n },
    ]);
    expect(paymentOptions({ ...offer, acceptStablecoin: false }, "0xT")).toHaveLength(1);
  });

  it("computes the dispute deadline from fulfilledAt (3 days)", () => {
    expect(disputeDeadline(1000)).toBe(1000 + 3 * 24 * 3600);
  });

  it("derives allowed order actions by role and state", () => {
    expect(orderActions({ status: "escrowed", isBuyer: false, isSeller: true, canOpenDispute: false, canSettle: false })).toEqual(["fulfill"]);
    expect(orderActions({ status: "fulfilled", isBuyer: true, isSeller: false, canOpenDispute: true, canSettle: false })).toEqual(["dispute"]);
    expect(orderActions({ status: "fulfilled", isBuyer: false, isSeller: true, canOpenDispute: false, canSettle: true })).toEqual(["settle"]);
    // Marketplace.settleOrder reverts OnlySeller: a buyer or bystander never gets the settle action.
    expect(orderActions({ status: "fulfilled", isBuyer: false, isSeller: false, canOpenDispute: false, canSettle: true })).toEqual([]);
    expect(orderActions({ status: "fulfilled", isBuyer: true, isSeller: false, canOpenDispute: false, canSettle: true })).toEqual([]);
    expect(orderActions({ status: "settled", isBuyer: true, isSeller: false, canOpenDispute: false, canSettle: false })).toEqual([]);
  });
});
