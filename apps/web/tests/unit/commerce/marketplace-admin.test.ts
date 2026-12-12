import { describe, expect, it } from "vitest";

import { marketplaceReadiness } from "../../../lib/commerce/marketplace-admin";

const ZERO = "0x0000000000000000000000000000000000000000";
const A = "0x00000000000000000000000000000000000000a1";

describe("marketplace readiness", () => {
  it("lists what is still missing for orders to settle", () => {
    expect(marketplaceReadiness({ active: false, communityToken: ZERO, revenueRouter: ZERO, commerceDisputes: ZERO })).toEqual(["active", "communityToken", "revenueRouter", "commerceDisputes"]);
  });

  it("is ready when active and wired", () => {
    expect(marketplaceReadiness({ active: true, communityToken: A, revenueRouter: A, commerceDisputes: A })).toEqual([]);
  });

  it("treats a community token as optional only when stablecoin-only is intended (still reported)", () => {
    expect(marketplaceReadiness({ active: true, communityToken: ZERO, revenueRouter: A, commerceDisputes: A })).toEqual(["communityToken"]);
  });
});
