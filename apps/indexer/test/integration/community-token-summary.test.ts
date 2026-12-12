import { describe, expect, it } from "vitest";

import { summarizeToken, type TokenEventRow } from "../../src/economy/community-token";

const ev = (kind: TokenEventRow["kind"], a = 0n, b = 0n, c = 0n): TokenEventRow => ({ kind, a, b, c });

describe("community token summary", () => {
  it("totals mints, redemptions, fees and treasury movement", () => {
    const s = summarizeToken([
      ev("minted", 100n, 100n),
      ev("minted", 50n, 50n),
      ev("redeemed", 40n, 38n, 2n),
      ev("treasuryDeposit", 10n),
      ev("treasuryWithdrawal", 4n),
    ]);
    expect(s).toEqual({ mintedTokens: 150n, mintedBacking: 150n, redeemedTokens: 40n, redeemedBacking: 38n, fees: 2n, treasuryDeposited: 10n, treasuryWithdrawn: 4n });
  });

  it("is zero for no events", () => {
    expect(summarizeToken([]).mintedTokens).toBe(0n);
  });
});
