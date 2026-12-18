import { stringToHex } from "viem";

/** `GET /communities/:id/investments` row: one investment SBT, minted at investment (SHI-333). */
export type InvestmentDto = {
  id: string;
  communityId: number;
  cohortId: number;
  tokenId: string;
  investor: string;
  /** Invested amount in base units (decimal string). */
  amount: string;
  txHash: string;
  blockNumber: string;
  issuedAt: string;
  /** Set when a full refund ended the investment. */
  endedAt: string | null;
};

/** Invested amount per cohort for one investor (or everyone), ordered by cohort id. */
export function totalsByCohort(items: InvestmentDto[], investor?: string): Array<{ cohortId: number; amount: bigint; tokens: number }> {
  const wanted = investor?.toLowerCase();
  const map = new Map<number, { cohortId: number; amount: bigint; tokens: number }>();
  for (const item of items) {
    if (wanted && item.investor.toLowerCase() !== wanted) continue;
    const cur = map.get(item.cohortId) ?? { cohortId: item.cohortId, amount: 0n, tokens: 0 };
    cur.amount += BigInt(item.amount);
    cur.tokens += 1;
    map.set(item.cohortId, cur);
  }
  return [...map.values()].sort((a, b) => a.cohortId - b.cohortId);
}

export function metadataToBytes(text: string): `0x${string}` {
  const trimmed = text.trim();
  return trimmed ? stringToHex(trimmed) : "0x";
}

export type InvestBlock = "wallet-disconnected" | "loading" | "amount" | "paused" | "round-closed" | "above-target" | "insufficient-usdc";

/** `open`: the round takes money now (OPEN and before its deadline); `remaining`: room left below the target. */
export type RoundOpenState = { open: boolean; remaining: bigint };

export type InvestPlan = { needsApproval: boolean; blocked: InvestBlock | null };

/** Everything the Invest card needs to decide: one USDC approval (if short) then one invest call into escrow. */
export function planInvest(input: {
  amount: bigint | null;
  balance: bigint | null;
  allowance: bigint | null;
  walletConnected: boolean;
  paused: boolean;
  round: RoundOpenState | null;
}): InvestPlan {
  const needsApproval = input.allowance === null || input.allowance < (input.amount ?? 1n);
  const blocked = ((): InvestBlock | null => {
    if (!input.walletConnected) return "wallet-disconnected";
    if (input.round === null || input.balance === null || input.allowance === null) return "loading";
    if (input.amount === null) return "amount";
    if (input.paused) return "paused";
    if (!input.round.open) return "round-closed";
    if (input.amount > input.round.remaining) return "above-target";
    if (input.balance < input.amount) return "insufficient-usdc";
    return null;
  })();
  return { needsApproval, blocked };
}
