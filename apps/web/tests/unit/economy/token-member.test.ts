import { describe, expect, it } from "vitest";

import { amountInputError, needsApproval, parseTokenAmount, previewMint, redeemBlockReason } from "../../../lib/economy/token-member";

describe("token member helpers", () => {
  it("parses decimal input into base units and rejects bad input", () => {
    expect(parseTokenAmount("1.5", 6)).toBe(1_500_000n);
    expect(parseTokenAmount("1.5", 18)).toBe(1_500_000_000_000_000_000n);
    expect(parseTokenAmount("", 6)).toBeNull();
    expect(parseTokenAmount("abc", 6)).toBeNull();
    expect(parseTokenAmount("0", 6)).toBeNull();
    expect(parseTokenAmount("-1", 6)).toBeNull();
  });

  it("rejects more fractional digits than the token decimals instead of rounding them", () => {
    expect(parseTokenAmount("1.0000009", 6)).toBeNull();
    expect(parseTokenAmount("1.000001", 6)).toBe(1_000_001n);
    expect(parseTokenAmount("1.5", 0)).toBeNull();
    expect(parseTokenAmount("2", 0)).toBe(2n);
    expect(parseTokenAmount("0.0000001", 6)).toBeNull();
    expect(amountInputError("1.0000009", 6)).toBe("decimals");
    expect(amountInputError("abc", 6)).toBe("invalid");
    expect(amountInputError("0", 6)).toBe("invalid");
    expect(amountInputError("", 6)).toBeNull();
    expect(amountInputError("1.5", 6)).toBeNull();
  });

  it("previews mint 1:1 and flags max supply overflow", () => {
    expect(previewMint(100n, 0n, 1000n)).toEqual({ tokens: 100n, exceedsMaxSupply: false });
    expect(previewMint(100n, 950n, 1000n)).toEqual({ tokens: 100n, exceedsMaxSupply: true });
  });

  it("requires approval only when allowance is below the amount", () => {
    expect(needsApproval(99n, 100n)).toBe(true);
    expect(needsApproval(100n, 100n)).toBe(false);
  });

  it("explains why redeem is blocked", () => {
    expect(redeemBlockReason({ amount: 10n, balance: 5n, paused: false })).toBe("insufficient-balance");
    expect(redeemBlockReason({ amount: 5n, balance: 5n, paused: true })).toBe("paused");
    expect(redeemBlockReason({ amount: 5n, balance: 5n, paused: false })).toBeNull();
  });
});
