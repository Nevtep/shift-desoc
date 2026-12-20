import { describe, expect, it } from "vitest";

import { getStableTokenOptions } from "../../../../lib/deploy/stable-tokens";

describe("getStableTokenOptions", () => {
  it("returns the chain's USDC", () => {
    expect(getStableTokenOptions(8453)[0].label).toBe("USDC (Base)");
  });

  it("falls back to the deployment's default chain for chains without a listed token", () => {
    expect(getStableTokenOptions(1)).toEqual(getStableTokenOptions(84532));
    expect(getStableTokenOptions(42)[0].label).toBe("USDC (Base Sepolia)");
  });

  it("never borrows another chain's token for an enabled chain without USDC", () => {
    const prev = process.env.NEXT_PUBLIC_CHAIN_IDS;
    try {
      process.env.NEXT_PUBLIC_CHAIN_IDS = "84532,1";
      expect(getStableTokenOptions(1)).toEqual([]);
    } finally {
      if (prev === undefined) delete process.env.NEXT_PUBLIC_CHAIN_IDS;
      else process.env.NEXT_PUBLIC_CHAIN_IDS = prev;
    }
  });
});
