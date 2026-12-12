import { describe, expect, it } from "vitest";

import { backingModeLabel, isBackedOnly, previewRedemption } from "../../../lib/economy/community-token";
import token from "../../../abis/CommunityToken.json" assert { type: "json" };

describe("community token helpers", () => {
  it("labels backing modes", () => {
    expect(backingModeLabel(0)).toBe("unbacked");
    expect(backingModeLabel(1n)).toBe("single-asset");
    expect(backingModeLabel(9)).toBe("unknown");
  });

  it("flags backed-only functions", () => {
    expect(isBackedOnly("mint")).toBe(true);
    expect(isBackedOnly("mintTo")).toBe(false);
    expect(isBackedOnly("pause")).toBe(false);
  });

  it("previews redemption like the contract (1:1, fee bps) and zero when unbacked", () => {
    expect(previewRedemption(1000n, 100n, true)).toEqual({ gross: 1000n, fee: 10n, net: 990n });
    expect(previewRedemption(1000n, 100n, false)).toEqual({ gross: 0n, fee: 0n, net: 0n });
  });

  it("ABI has the functions the panels call", () => {
    const names = new Set((token.abi as Array<{ type: string; name?: string }>).filter((i) => i.type === "function").map((i) => i.name));
    for (const n of ["backingMode", "pause", "unpause", "mintTo", "setTreasury", "setMaxSupply", "withdrawFromTreasury", "mint", "redeem", "calculateRedemption"]) expect(names.has(n)).toBe(true);
  });
});
