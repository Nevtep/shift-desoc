import { describe, expect, it } from "vitest";

import { CLAIMABLE_FUNCTION, CLAIM_FUNCTION, REVENUE_KINDS, parseClaimKind, routeRevenueArgs } from "../../../lib/economy/revenue";
import revenueRouter from "../../../abis/RevenueRouter.json" assert { type: "json" };

describe("revenue helpers", () => {
  it("maps claim kinds to functions that exist on the RevenueRouter ABI", () => {
    const names = new Set((revenueRouter.abi as Array<{ type: string; name?: string }>).filter((i) => i.type === "function").map((i) => i.name));
    for (const kind of ["position", "investment"] as const) {
      expect(names.has(CLAIM_FUNCTION[kind])).toBe(true);
      expect(names.has(CLAIMABLE_FUNCTION[kind])).toBe(true);
    }
  });

  it("rejects unknown claim kinds", () => {
    expect(parseClaimKind("position")).toBe("position");
    expect(() => parseClaimKind("x")).toThrow();
  });

  it("SHI-333: lists the indexer revenue kinds, with no spillover", () => {
    expect(REVENUE_KINDS).toEqual(["distributed", "treasury", "positions", "cohorts", "withdrawn", "project"]);
  });

  it("SHI-333: routeRevenue takes the project id as third argument (0 = untagged)", () => {
    const route = (revenueRouter.abi as Array<{ type: string; name?: string; inputs?: Array<{ name: string }> }>).find((i) => i.name === "routeRevenue")!;
    expect(route.inputs!.map((i) => i.name)).toEqual(["token", "amount", "projectId"]);
    expect(routeRevenueArgs({ token: "0x1", amount: 5n, projectId: undefined })).toEqual(["0x1", 5n, 0n]);
    expect(routeRevenueArgs({ token: "0x1", amount: 5n, projectId: 3n })).toEqual(["0x1", 5n, 3n]);
  });
});
