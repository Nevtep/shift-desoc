import { describe, expect, it } from "vitest";

import { summarizeRevenue, type RevenueEventRow } from "../../src/economy/revenue";

const ev = (kind: RevenueEventRow["kind"], amount: bigint, txHash?: string, token = "0xa"): RevenueEventRow => ({ kind, token, amount, txHash });

describe("revenue withdrawals are not revenue (SHI-320 S2/S3)", () => {
  it("counts a TreasuryWithdrawn event as withdrawn and never as treasury or distributed", () => {
    const s = summarizeRevenue([ev("distributed", 100n, "0x1"), ev("treasury", 30n, "0x1"), ev("withdrawn", 30n, "0x2")]);
    expect(s["0xa"].treasury).toBe(30n);
    expect(s["0xa"].distributed).toBe(100n);
    expect(s["0xa"].withdrawn).toBe(30n);
  });

  it("reclassifies an orphan TreasuryAllocated (old withdrawTreasury) as withdrawn", () => {
    const s = summarizeRevenue([
      ev("treasury", 30n, "0x1"),
      ev("positions", 20n, "0x1"),
      ev("distributed", 100n, "0x1"),
      ev("treasury", 30n, "0x2"), // withdrawTreasury of an old deployment: no RevenueDistributed in this tx
    ]);
    expect(s["0xa"].treasury).toBe(30n);
    expect(s["0xa"].withdrawn).toBe(30n);
  });

  it("keeps the pairing per token, so another token's distribution does not rescue an orphan", () => {
    const s = summarizeRevenue([ev("distributed", 5n, "0x1", "0xb"), ev("treasury", 7n, "0x1", "0xa")]);
    expect(s["0xa"].treasury).toBe(0n);
    expect(s["0xa"].withdrawn).toBe(7n);
  });

  it("leaves rows without a txHash untouched (legacy callers)", () => {
    const s = summarizeRevenue([ev("treasury", 9n)]);
    expect(s["0xa"].treasury).toBe(9n);
    expect(s["0xa"].withdrawn).toBe(0n);
  });
});

describe("project revenue (SHI-333)", () => {
  it("sums the sales routed for a project without counting them again as distributed", () => {
    const s = summarizeRevenue([ev("distributed", 40n, "0x1"), ev("project", 40n, "0x1"), ev("project", 10n, "0x3")]);
    expect(s["0xa"].project).toBe(50n);
    expect(s["0xa"].distributed).toBe(40n);
  });
});
