import { parseUnits } from "viem";

/** Parses a positive decimal string into base units; null when empty, malformed, or zero. */
export function parseTokenAmount(input: string, decimals: number): bigint | null {
  const trimmed = input.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  try {
    const value = parseUnits(trimmed, decimals);
    return value > 0n ? value : null;
  } catch {
    return null;
  }
}

/** CommunityToken.mint is 1:1 with the backing asset; flags amounts that would exceed maxSupply. */
export function previewMint(amount: bigint, totalSupply: bigint, maxSupply: bigint) {
  return { tokens: amount, exceedsMaxSupply: totalSupply + amount > maxSupply };
}

export function needsApproval(allowance: bigint, amount: bigint): boolean {
  return allowance < amount;
}

export type RedeemBlockReason = "not-backed" | "paused" | "insufficient-balance" | null;

export function redeemBlockReason(input: { amount: bigint; balance: bigint; paused: boolean; backed: boolean }): RedeemBlockReason {
  if (!input.backed) return "not-backed";
  if (input.paused) return "paused";
  if (input.amount > input.balance) return "insufficient-balance";
  return null;
}
