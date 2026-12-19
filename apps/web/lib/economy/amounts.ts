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

export function needsApproval(allowance: bigint, amount: bigint): boolean {
  return allowance < amount;
}

/** The token's `decimals()`; there is no safe default, so an unreadable value is null. */
export function onchainDecimals(raw: unknown): number | null {
  if (typeof raw !== "number" && typeof raw !== "bigint") return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 77 ? n : null;
}
