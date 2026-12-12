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
});
