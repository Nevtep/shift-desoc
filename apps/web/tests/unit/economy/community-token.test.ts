import { describe, expect, it } from "vitest";

import { onchainDecimals, previewRedemption } from "../../../lib/economy/community-token";
import token from "../../../abis/CommunityToken.json" assert { type: "json" };

describe("community token helpers (always backed 1:1 by the backing asset)", () => {
  it("previews redemption like the contract (1:1 gross, fee bps to the treasury)", () => {
    expect(previewRedemption(1000n, 100n)).toEqual({ gross: 1000n, fee: 10n, net: 990n });
    expect(previewRedemption(1000n, 0n)).toEqual({ gross: 1000n, fee: 0n, net: 1000n });
  });

  it("uses the on-chain decimals and never falls back to a hard-coded 6 or 18", () => {
    expect(onchainDecimals(6)).toBe(6);
    expect(onchainDecimals(18n)).toBe(18);
    expect(onchainDecimals(undefined)).toBeNull();
    expect(onchainDecimals("x")).toBeNull();
    expect(onchainDecimals(300)).toBeNull();
  });

  it("ABI has the functions the panels call", () => {
    const names = new Set((token.abi as Array<{ type: string; name?: string }>).filter((i) => i.type === "function").map((i) => i.name));
    for (const n of ["pause", "unpause", "mintTo", "setTreasury", "setMaxSupply", "mint", "redeem", "calculateRedemption", "USDC", "decimals", "totalSupply"]) expect(names.has(n)).toBe(true);
  });

  it("ABI no longer has the removed unbacked mode, treasury withdrawal or emergency functions", () => {
    const names = new Set((token.abi as Array<{ type: string; name?: string }>).filter((i) => i.type === "function").map((i) => i.name));
    for (const n of ["backingMode", "depositToTreasury", "withdrawFromTreasury", "requestEmergencyWithdrawal", "executeEmergencyWithdrawal"]) expect(names.has(n)).toBe(false);
  });
});
