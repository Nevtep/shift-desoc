import { describe, expect, it } from "vitest";

import { dateToUnix, encodeHousingParams, planPurchase } from "../../../../lib/commerce/purchase";
import { canCancelUndelivered, canOpenClaim, claimEndLabel, formatPrice, isPurchasable, parseSelectors, type StoreOfferDto } from "../../../../lib/commerce/store";

const offer = (over: Partial<StoreOfferDto> = {}): StoreOfferDto => ({
  id: "1:1",
  offerId: "1",
  deliveryRole: "0x" + "0".repeat(64),
  stockType: 0,
  provider: "0x" + "0".repeat(40),
  productId: "0",
  projectId: "0",
  currency: "0x" + "0".repeat(40),
  active: true,
  basePrice: "5000000",
  stock: "3",
  createdAtBlock: "1",
  ...over,
});

describe("isPurchasable", () => {
  it("needs an active offer with a price and, for counted stock, a unit left", () => {
    expect(isPurchasable(offer())).toBe(true);
    expect(isPurchasable(offer({ stock: "0" }))).toBe(false);
    expect(isPurchasable(offer({ active: false }))).toBe(false);
    expect(isPurchasable(offer({ basePrice: "0" }))).toBe(false);
    expect(isPurchasable(offer({ stockType: 1, stock: null }))).toBe(true);
    expect(isPurchasable(offer({ stockType: 2, stock: null }))).toBe(true);
  });
});

describe("order actions", () => {
  it("lets the buyer cancel only an escrowed order whose delivery window has passed", () => {
    expect(canCancelUndelivered({ status: "escrowed", deliverBy: "100" }, 101)).toBe(true);
    expect(canCancelUndelivered({ status: "escrowed", deliverBy: "100" }, 100)).toBe(false);
    expect(canCancelUndelivered({ status: "escrowed", deliverBy: "0" }, 999)).toBe(false);
    expect(canCancelUndelivered({ status: "fulfilled", deliverBy: "100" }, 999)).toBe(false);
  });
  it("opens a claim only on a delivered order", () => {
    expect(canOpenClaim({ status: "fulfilled" })).toBe(true);
    expect(canOpenClaim({ status: "escrowed" })).toBe(false);
  });
});

describe("formatting and parsing", () => {
  it("formats prices with the token decimals and falls back to base units", () => {
    expect(formatPrice("5000000", 6)).toBe("5");
    expect(formatPrice("5000000", null)).toBe("5000000");
    expect(formatPrice(null, 6)).toBe("—");
  });
  it("names how a claim ended", () => {
    expect(claimEndLabel(4)).toBe("jury");
    expect(claimEndLabel(null)).toBeNull();
  });
  it("parses 4-byte selectors and rejects anything else", () => {
    expect(parseSelectors("0xdeadbeef, 0x12345678")).toEqual(["0xdeadbeef", "0x12345678"]);
    expect(() => parseSelectors("")).toThrow();
    expect(() => parseSelectors("0x1234")).toThrow(/invalid selector/);
  });
});

describe("planPurchase", () => {
  const base = { price: 10n, balance: 20n, allowance: 10n, offerActive: true, communityActive: true, storePaused: false, walletConnected: true };
  it("is ready when the facts line up", () => {
    expect(planPurchase(base)).toEqual({ blocked: null, needsApproval: false });
  });
  it("asks for an approval when the allowance is short", () => {
    expect(planPurchase({ ...base, allowance: 9n }).needsApproval).toBe(true);
  });
  it("names the first reason it is blocked", () => {
    expect(planPurchase({ ...base, walletConnected: false }).blocked).toBe("noWallet");
    expect(planPurchase({ ...base, price: null }).blocked).toBe("noPrice");
    expect(planPurchase({ ...base, offerActive: false }).blocked).toBe("offerInactive");
    expect(planPurchase({ ...base, communityActive: false }).blocked).toBe("communityInactive");
    expect(planPurchase({ ...base, storePaused: true }).blocked).toBe("storePaused");
    expect(planPurchase({ ...base, balance: 9n }).blocked).toBe("insufficientBalance");
  });
});

describe("housing params", () => {
  it("encodes (uint64 checkIn, uint64 checkOut) and rejects an inverted stay", () => {
    expect(encodeHousingParams(1, 2)).toBe("0x" + "0".repeat(63) + "1" + "0".repeat(63) + "2");
    expect(() => encodeHousingParams(2, 2)).toThrow();
  });
  it("turns a date into UTC seconds and rejects malformed input", () => {
    expect(dateToUnix("1970-01-02")).toBe(86400);
    expect(dateToUnix("02/01/1970")).toBeNull();
  });
});
