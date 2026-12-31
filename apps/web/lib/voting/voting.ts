import { formatUnits, getAddress, isAddress } from "viem";

const ZERO = "0x0000000000000000000000000000000000000000";

export type DelegationState =
  | { status: "undelegated"; needsAction: boolean }
  | { status: "self"; needsAction: false }
  | { status: "other"; delegatee: string; needsAction: false };

/** Votes only count once delegated: an undelegated holder with tokens has zero voting power. */
export function assessDelegation(account: string, delegatee: string, balance: bigint): DelegationState {
  if (!delegatee || delegatee.toLowerCase() === ZERO) return { status: "undelegated", needsAction: balance > 0n };
  if (delegatee.toLowerCase() === account.toLowerCase()) return { status: "self", needsAction: false };
  return { status: "other", delegatee, needsAction: false };
}

/** Votes and membership tokens; the membership token always has 18 decimals. */
export function formatVotes(value: bigint, decimals = 18): string {
  const text = formatUnits(value, decimals);
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

export function parseDelegatee(input: string): { ok: true; value: `0x${string}` } | { ok: false } {
  const trimmed = input.trim();
  if (!isAddress(trimmed, { strict: false })) return { ok: false };
  return { ok: true, value: getAddress(trimmed) };
}
