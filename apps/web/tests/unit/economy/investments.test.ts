import { describe, expect, it } from "vitest";

import { metadataToBytes, parseWeight, totalsByCohort, type InvestmentDto } from "../../../lib/economy/investments";

const row = (over: Partial<InvestmentDto>): InvestmentDto => ({
  id: "1:1", communityId: 1, cohortId: 1, tokenId: "1", investor: "0xAa", weight: 10, txHash: "0x", blockNumber: "1", issuedAt: "", ...over,
});

describe("investment helpers", () => {
  it("sums weight per cohort, optionally for one investor (case-insensitive)", () => {
    const items = [row({}), row({ tokenId: "2", weight: 5 }), row({ tokenId: "3", cohortId: 2, investor: "0xbb", weight: 7 })];
    expect(totalsByCohort(items)).toEqual([{ cohortId: 1, weight: 15, tokens: 2 }, { cohortId: 2, weight: 7, tokens: 1 }]);
    expect(totalsByCohort(items, "0xAA")).toEqual([{ cohortId: 1, weight: 15, tokens: 2 }]);
  });

  it("validates uint32 weight", () => {
    expect(parseWeight("12")).toBe(12);
    expect(() => parseWeight(0)).toThrow();
    expect(() => parseWeight(2 ** 32)).toThrow();
  });

  it("encodes metadata as bytes", () => {
    expect(metadataToBytes("  ")).toBe("0x");
    expect(metadataToBytes("a")).toBe("0x61");
  });
});
