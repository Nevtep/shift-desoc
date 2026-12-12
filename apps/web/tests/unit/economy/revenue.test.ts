import { describe, expect, it } from "vitest";

import { CLAIMABLE_FUNCTION, CLAIM_FUNCTION, parseClaimKind } from "../../../lib/economy/revenue";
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
});
