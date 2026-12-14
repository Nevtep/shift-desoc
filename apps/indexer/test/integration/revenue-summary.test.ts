import { describe, expect, it } from "vitest";

import { summarizeRevenue, type RevenueEventRow } from "../../src/economy/revenue";

const ev = (kind: RevenueEventRow["kind"], token: string, amount: bigint): RevenueEventRow => ({ kind, token, amount });

describe("revenue summary", () => {
  it("aggregates allocations per token", () => {
    const summary = summarizeRevenue([
      ev("distributed", "0xa", 100n),
      ev("treasury", "0xa", 30n),
      ev("positions", "0xa", 20n),
      ev("cohorts", "0xa", 40n),
      ev("spillover", "0xa", 10n),
      ev("distributed", "0xb", 5n),
    ]);
    expect(summary["0xa"]).toEqual({ distributed: 100n, treasury: 30n, positions: 20n, cohorts: 40n, spillover: 10n, withdrawn: 0n, tagged: 0n });
    expect(summary["0xb"].distributed).toBe(5n);
    expect(summary["0xb"].treasury).toBe(0n);
  });

  it("normalizes token casing", () => {
    const summary = summarizeRevenue([ev("distributed", "0xAB", 1n), ev("distributed", "0xab", 2n)]);
    expect(Object.keys(summary)).toEqual(["0xab"]);
    expect(summary["0xab"].distributed).toBe(3n);
  });
});
