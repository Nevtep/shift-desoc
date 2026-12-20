import { describe, expect, it } from "vitest";

import {
  assertChainEnabled,
  getChain,
  getChainName,
  getDefaultChainId,
  getEnabledChainIds,
  getStableTokenOptions,
  isChainEnabled,
  addressExplorerUrl,
  txExplorerUrl,
  parseEnabledChainIds
} from "../../../../lib/chains/registry";

describe("chain registry", () => {
  it("defaults to Base Sepolia only when the env is unset or blank", () => {
    expect(parseEnabledChainIds(undefined)).toEqual([84532]);
    expect(parseEnabledChainIds("  ")).toEqual([84532]);
  });

  it("parses a comma separated list and de-duplicates", () => {
    expect(parseEnabledChainIds("84532, 8453,8453")).toEqual([84532, 8453]);
  });

  it("fails loudly on unknown or malformed ids", () => {
    expect(() => parseEnabledChainIds("84532,999999")).toThrow(/999999/);
    expect(() => parseEnabledChainIds("abc")).toThrow(/abc/);
  });

  it("describes known chains", () => {
    expect(getChain(84532)).toMatchObject({ name: "Base Sepolia", isProduction: false });
    expect(getChain(8453)).toMatchObject({ name: "Base", isProduction: true });
    expect(getChain(1)).toMatchObject({ isProduction: true });
    expect(getChain(42)).toBeUndefined();
  });

  it("falls back to a generic chain name for unknown ids", () => {
    expect(getChainName(84532)).toBe("Base Sepolia");
    expect(getChainName(42)).toBe("Chain 42");
  });

  it("builds explorer urls per chain", () => {
    expect(txExplorerUrl(84532, "0xabc")).toBe("https://sepolia.basescan.org/tx/0xabc");
    expect(txExplorerUrl(8453, "0xabc")).toBe("https://basescan.org/tx/0xabc");
    expect(txExplorerUrl(11155111, "0xabc")).toBe("https://sepolia.etherscan.io/tx/0xabc");
    expect(txExplorerUrl(1, "0xabc")).toBe("https://etherscan.io/tx/0xabc");
    expect(addressExplorerUrl(8453, "0xdef")).toBe("https://basescan.org/address/0xdef");
  });

  it("returns undefined explorer urls for unknown chains", () => {
    expect(txExplorerUrl(42, "0xabc")).toBeUndefined();
  });

  it("lists USDC per chain and nothing for chains without one", () => {
    expect(getStableTokenOptions(84532)).toEqual([
      { label: "USDC (Base Sepolia)", address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" }
    ]);
    expect(getStableTokenOptions(8453)).toEqual([
      { label: "USDC (Base)", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }
    ]);
    expect(getStableTokenOptions(42)).toEqual([]);
  });

  it("reads the enabled set from NEXT_PUBLIC_CHAIN_IDS at call time", () => {
    const prev = process.env.NEXT_PUBLIC_CHAIN_IDS;
    try {
      delete process.env.NEXT_PUBLIC_CHAIN_IDS;
      expect(getEnabledChainIds()).toEqual([84532]);
      expect(isChainEnabled(8453)).toBe(false);
      expect(getDefaultChainId()).toBe(84532);
      process.env.NEXT_PUBLIC_CHAIN_IDS = "8453,84532";
      expect(getEnabledChainIds()).toEqual([84532, 8453]);
      expect(isChainEnabled(8453)).toBe(true);
      expect(getDefaultChainId()).toBe(84532);
    } finally {
      if (prev === undefined) delete process.env.NEXT_PUBLIC_CHAIN_IDS;
      else process.env.NEXT_PUBLIC_CHAIN_IDS = prev;
    }
  });

  it("never allows a production chain unless the env enables it", () => {
    const prev = process.env.NEXT_PUBLIC_CHAIN_IDS;
    try {
      process.env.NEXT_PUBLIC_CHAIN_IDS = "84532";
      expect(() => assertChainEnabled(84532)).not.toThrow();
      expect(() => assertChainEnabled(8453)).toThrow(/8453/);
      expect(() => assertChainEnabled(1)).toThrow();
      process.env.NEXT_PUBLIC_CHAIN_IDS = "84532,8453";
      expect(() => assertChainEnabled(8453)).not.toThrow();
    } finally {
      if (prev === undefined) delete process.env.NEXT_PUBLIC_CHAIN_IDS;
      else process.env.NEXT_PUBLIC_CHAIN_IDS = prev;
    }
  });
});
