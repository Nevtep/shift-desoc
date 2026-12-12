import { stringToHex } from "viem";

export type InvestmentDto = {
  id: string;
  communityId: number;
  cohortId: number;
  tokenId: string;
  investor: string;
  weight: number;
  txHash: string;
  blockNumber: string;
  issuedAt: string;
};

/** Sum of investment weight per cohort for one investor, ordered by cohort id. */
export function totalsByCohort(items: InvestmentDto[], investor?: string): Array<{ cohortId: number; weight: number; tokens: number }> {
  const wanted = investor?.toLowerCase();
  const map = new Map<number, { cohortId: number; weight: number; tokens: number }>();
  for (const item of items) {
    if (wanted && item.investor.toLowerCase() !== wanted) continue;
    const cur = map.get(item.cohortId) ?? { cohortId: item.cohortId, weight: 0, tokens: 0 };
    cur.weight += item.weight;
    cur.tokens += 1;
    map.set(item.cohortId, cur);
  }
  return [...map.values()].sort((a, b) => a.cohortId - b.cohortId);
}

/** Investment weight is a uint32 on-chain; reject zero and overflow before the wallet prompt. */
export function parseWeight(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0 || n > 0xffffffff) throw new Error("Weight must be an integer between 1 and 4294967295");
  return n;
}

export function metadataToBytes(text: string): `0x${string}` {
  const trimmed = text.trim();
  return trimmed ? stringToHex(trimmed) : "0x";
}
