import { describe, expect, it } from "vitest";
import { stringToHex } from "viem";

import { decodeReason, formatCapBps, parseCapBps } from "../../../lib/economy/treasury";
import adapter from "../../../abis/TreasuryAdapter.json" assert { type: "json" };

describe("treasury helpers", () => {
  it("decodes validateSpend reasons", () => {
    expect(decodeReason(stringToHex("AMOUNT_EXCEEDS_CAP", { size: 32 }))).toMatch(/cap/);
    expect(decodeReason(stringToHex("OK", { size: 32 }))).toBe("ok");
    expect(decodeReason(stringToHex("WEIRD", { size: 32 }))).toBe("WEIRD");
  });

  it("validates and formats caps", () => {
    expect(parseCapBps("2500")).toBe(2500);
    expect(() => parseCapBps(10001)).toThrow();
    expect(formatCapBps("2500")).toBe("25%");
  });

  it("the ABI exposes every function the panel calls", () => {
    const names = new Set((adapter.abi as Array<{ type: string; name?: string }>).filter((i) => i.type === "function").map((i) => i.name));
    for (const n of ["setTokenAllowed", "setDestinationAllowed", "setVaultAdapterAllowed", "setCapBps", "validateSpend", "buildERC20TransferTx", "maxSpendPerTx"]) {
      expect(names.has(n)).toBe(true);
    }
  });
});
