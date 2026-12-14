import { parseUnits } from "viem";

const DECIMAL_INPUT = /^\d+(\.\d+)?$/;

/** Fractional digits typed beyond what the token can represent (parseUnits would silently round them). */
function exceedsDecimals(trimmed: string, decimals: number): boolean {
  const fraction = trimmed.split(".")[1] ?? "";
  return fraction.length > decimals;
}

/**
 * Parses a positive decimal string into base units; null when empty, malformed, zero, or when it has more
 * fractional digits than `decimals` (never rounded).
 */
export function parseTokenAmount(input: string, decimals: number): bigint | null {
  const trimmed = input.trim();
  if (!DECIMAL_INPUT.test(trimmed) || exceedsDecimals(trimmed, decimals)) return null;
  try {
    const value = parseUnits(trimmed, decimals);
    return value > 0n ? value : null;
  } catch {
    return null;
  }
}

/** Why a non-empty amount input is rejected, so the UI can say it in text; null when empty or valid. */
export function amountInputError(input: string, decimals: number): "invalid" | "decimals" | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (DECIMAL_INPUT.test(trimmed) && exceedsDecimals(trimmed, decimals)) return "decimals";
  return parseTokenAmount(trimmed, decimals) === null ? "invalid" : null;
}

/** CommunityToken.mint is 1:1 with the backing asset; flags amounts that would exceed maxSupply. */
export function previewMint(amount: bigint, totalSupply: bigint, maxSupply: bigint) {
  return { tokens: amount, exceedsMaxSupply: totalSupply + amount > maxSupply };
}

export function needsApproval(allowance: bigint, amount: bigint): boolean {
  return allowance < amount;
}

export type RedeemBlockReason = "paused" | "insufficient-balance" | null;

export function redeemBlockReason(input: { amount: bigint; balance: bigint; paused: boolean }): RedeemBlockReason {
  if (input.paused) return "paused";
  if (input.amount > input.balance) return "insufficient-balance";
  return null;
}
