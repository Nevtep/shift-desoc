import { describe, expect, it } from "vitest";

import { currencyState, offerCurrencyOptions, offerProjectOptions, type MarketplaceCurrencyDto } from "../../../lib/commerce/currencies";

const USDC = "0x00000000000000000000000000000000000000c1";
const EURC = "0x00000000000000000000000000000000000000e1";
const ZERO = "0x0000000000000000000000000000000000000000";

const row = (over: Partial<MarketplaceCurrencyDto> = {}): MarketplaceCurrencyDto => ({
  id: `1:${EURC}`,
  communityId: 1,
  currency: EURC,
  status: "pending",
  objectionKey: "0xkey",
  objectionEndsAt: "1000",
  updatedAt: "2026-12-18",
  blocked: false,
  ...over,
});

describe("marketplace currencies (SHI-331)", () => {
  it("offers the investment currency first (zero address) and then the other accepted currencies", () => {
    const options = offerCurrencyOptions({ communityId: 1, investmentCurrency: USDC, accepted: [USDC, EURC], currencies: [] }, "Investment currency");
    expect(options).toEqual([
      { value: ZERO, label: `Investment currency (${USDC})` },
      { value: EURC, label: EURC },
    ]);
  });

  it("offers only the investment currency when the indexer has none listed", () => {
    expect(offerCurrencyOptions(null, "Investment currency")).toEqual([{ value: ZERO, label: "Investment currency" }]);
  });

  it("lists the whole community first, then each project", () => {
    expect(offerProjectOptions([{ projectId: "4", cid: "ipfs://hens" }], "Whole community")).toEqual([
      { value: "0", label: "Whole community" },
      { value: "4", label: "#4 ipfs://hens" },
    ]);
  });

  it("a pending currency waits for its window, then anyone accepts it unless investors blocked it", () => {
    expect(currencyState(row(), 1000)).toBe("objection-open");
    expect(currencyState(row(), 1001)).toBe("ready");
    expect(currencyState(row({ blocked: true }), 1001)).toBe("blocked");
    expect(currencyState(row({ status: "accepted" }), 1001)).toBe("accepted");
    expect(currencyState(row({ status: "removed" }), 1001)).toBe("removed");
    expect(currencyState(row({ status: "rejected" }), 1001)).toBe("rejected");
  });
});
