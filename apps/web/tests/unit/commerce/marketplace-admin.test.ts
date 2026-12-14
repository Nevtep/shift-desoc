import { describe, expect, it } from "vitest";

import { buildCreateOfferArgs, buildOfferUpdateArgs, marketplaceReadiness, parseOfferForm } from "../../../lib/commerce/marketplace-admin";
import market from "../../../abis/Marketplace.json" assert { type: "json" };

const ZERO = "0x0000000000000000000000000000000000000000";
const A = "0x00000000000000000000000000000000000000a1";

describe("marketplace readiness", () => {
  it("lists what is still missing for orders to settle", () => {
    expect(marketplaceReadiness({ active: false, communityToken: ZERO, revenueRouter: ZERO, commerceDisputes: ZERO })).toEqual(["active", "communityToken", "revenueRouter", "commerceDisputes"]);
  });

  it("is ready when active and wired", () => {
    expect(marketplaceReadiness({ active: true, communityToken: A, revenueRouter: A, commerceDisputes: A })).toEqual([]);
  });

  it("always reports a missing community token: it is the only payment token", () => {
    expect(marketplaceReadiness({ active: true, communityToken: ZERO, revenueRouter: A, commerceDisputes: A })).toEqual(["communityToken"]);
  });
});

describe("admin offer form", () => {
  it("builds createOffer args with no stablecoin or accept flags (7 args, GENERIC)", () => {
    expect(buildCreateOfferArgs({ basePrice: 2_500_000n, operator: A, metadataURI: "ipfs://x" })).toEqual([0, ZERO, 0n, 2_500_000n, 0n, A, "ipfs://x"]);
  });

  it("matches the createOffer ABI arity of the merged Marketplace", () => {
    const fn = (market.abi as Array<{ type: string; name?: string; inputs?: unknown[] }>).find((i) => i.type === "function" && i.name === "createOffer");
    expect(fn?.inputs).toHaveLength(7);
    const names = (fn?.inputs as Array<{ name: string }>).map((i) => i.name);
    expect(names).not.toContain("stablecoin");
    expect(names).not.toContain("acceptStablecoin");
  });

  it("builds updateOffer args (offerId, active, basePrice; 0 keeps the price)", () => {
    expect(buildOfferUpdateArgs({ offerId: 3n, active: false })).toEqual([3n, false, 0n]);
    expect(buildOfferUpdateArgs({ offerId: 3n, active: true, basePrice: 9n })).toEqual([3n, true, 9n]);
  });

  it("parses the form in token decimals and rejects bad input with a typed reason", () => {
    expect(parseOfferForm({ price: "2.5", operator: A, metadataURI: "u" }, 6)).toEqual({ ok: true, value: { basePrice: 2_500_000n, operator: A, metadataURI: "u" } });
    expect(parseOfferForm({ price: "", operator: A, metadataURI: "" }, 6)).toEqual({ ok: false, reason: "price" });
    expect(parseOfferForm({ price: "0", operator: A, metadataURI: "" }, 6)).toEqual({ ok: false, reason: "price" });
    expect(parseOfferForm({ price: "1", operator: "0x1", metadataURI: "" }, 6)).toEqual({ ok: false, reason: "operator" });
    expect(parseOfferForm({ price: "1", operator: ZERO, metadataURI: "" }, 6)).toEqual({ ok: false, reason: "operator" });
  });
});
