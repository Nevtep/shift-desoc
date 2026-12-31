import { afterEach, describe, expect, it, vi } from "vitest";

import { getStableTokenOptions } from "../../../../lib/deploy/stable-tokens";

describe("getStableTokenOptions", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["84532", "USDC (Base Sepolia)"],
    ["84532,8453", "USDC (Base Sepolia)"],
    ["8453,84532", "USDC (Base Sepolia)"],
    ["8453", "USDC (Base)"],
  ])("with NEXT_PUBLIC_CHAIN_IDS=%s offers %s only", (chainIds, label) => {
    vi.stubEnv("NEXT_PUBLIC_CHAIN_IDS", chainIds);
    expect(getStableTokenOptions().map((option) => option.label)).toEqual([label]);
  });
});
