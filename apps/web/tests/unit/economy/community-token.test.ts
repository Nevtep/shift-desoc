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
    for (const n of ["pause", "unpause", "mintTo", "setTreasury", "setMaxSupply", "mint", "redeem", "calculateRedemption"]) expect(names.has(n)).toBe(true);
    // SHI-280: the token is always backed and has no treasury withdrawal; the panels still reading these are a later UI session
    for (const n of ["backingMode", "withdrawFromTreasury"]) expect(names.has(n)).toBe(false);
  });
});

import { EMERGENCY_DELAY_SECONDS, deriveEmergencyRequests, emergencyTimeRemaining } from "../../../lib/economy/community-token";

describe("emergency withdrawal requests", () => {
  const ev = (kind: string, id: bigint, amount: bigint, account: string, at: string) => ({ id: `${kind}${id}`, kind, account, a: String(id), b: String(amount), c: "0", note: null, txHash: "0x", at });

  it("derives pending and executed requests from events", () => {
    const rows = deriveEmergencyRequests([
      ev("emergencyRequested", 0n, 100n, "0xa", "2026-01-01T00:00:00.000Z"),
      ev("emergencyRequested", 1n, 50n, "0xb", "2026-01-02T00:00:00.000Z"),
      ev("emergencyExecuted", 0n, 100n, "0xr", "2026-01-09T00:00:00.000Z"),
      ev("minted", 0n, 5n, "0xc", "2026-01-03T00:00:00.000Z"),
    ]);
    expect(rows).toEqual([
      { requestId: "1", amount: "50", requester: "0xb", requestedAt: Date.parse("2026-01-02T00:00:00.000Z") / 1000, executed: false },
      { requestId: "0", amount: "100", requester: "0xa", requestedAt: Date.parse("2026-01-01T00:00:00.000Z") / 1000, executed: true },
    ]);
  });

  it("computes the seconds left in the 7-day delay", () => {
    expect(EMERGENCY_DELAY_SECONDS).toBe(7 * 86_400);
    expect(emergencyTimeRemaining(1000, 1000 + 86_400)).toBe(6 * 86_400);
    expect(emergencyTimeRemaining(1000, 1000 + 8 * 86_400)).toBe(0);
  });
});
