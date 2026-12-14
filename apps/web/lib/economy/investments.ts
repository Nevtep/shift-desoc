import { stringToHex } from "viem";

export type InvestmentDto = {
  id: string;
  communityId: number;
  cohortId: number;
  tokenId: string;
  investor: string;
  /** The deposited amount in base units (SBT weight == amount); a string when it exceeds a safe integer. */
  weight: number | string;
  /** Exact decimal string of the uint128 weight; `weight` is a JSON number and loses precision past 2^53. */
  weightExact?: string;
  txHash: string;
  blockNumber: string;
  issuedAt: string;
};

/** The exact weight as a decimal string (`weightExact` when the indexer sends it). */
export function investmentWeight(item: Pick<InvestmentDto, "weight" | "weightExact">): string {
  return item.weightExact ?? String(item.weight);
}

/** Sum of investment weight per cohort for one investor, ordered by cohort id. */
export function totalsByCohort(items: InvestmentDto[], investor?: string): Array<{ cohortId: number; weight: bigint; tokens: number }> {
  const wanted = investor?.toLowerCase();
  const map = new Map<number, { cohortId: number; weight: bigint; tokens: number }>();
  for (const item of items) {
    if (wanted && item.investor.toLowerCase() !== wanted) continue;
    const cur = map.get(item.cohortId) ?? { cohortId: item.cohortId, weight: 0n, tokens: 0 };
    cur.weight += BigInt(investmentWeight(item));
    cur.tokens += 1;
    map.set(item.cohortId, cur);
  }
  return [...map.values()].sort((a, b) => a.cohortId - b.cohortId);
}

export function metadataToBytes(text: string): `0x${string}` {
  const trimmed = text.trim();
  return trimmed ? stringToHex(trimmed) : "0x";
}

/** InvestmentCohortManager.invest issues an SBT whose weight equals the deposited amount. */
export function previewInvestmentWeight(amount: bigint): bigint {
  return amount;
}

export type InvestBlock = "wallet-disconnected" | "loading" | "amount" | "paused" | "cohort-inactive" | "cohort-expired" | "staged-cohort" | "insufficient-usdc";

export type CohortOpenState = { active: boolean; expired: boolean; staged: boolean };

export type InvestPlan = { needsApproval: boolean; weight: bigint; blocked: InvestBlock | null };

/** Everything the Invest card needs to decide: one USDC approval (if short) then one deposit call. */
export function planInvest(input: {
  amount: bigint | null;
  balance: bigint | null;
  allowance: bigint | null;
  walletConnected: boolean;
  paused: boolean;
  cohort: CohortOpenState | null;
}): InvestPlan {
  const amount = input.amount ?? 0n;
  const base = { needsApproval: input.allowance === null || input.allowance < (input.amount ?? 1n), weight: previewInvestmentWeight(amount) };
  const blocked = ((): InvestBlock | null => {
    if (!input.walletConnected) return "wallet-disconnected";
    if (input.cohort === null || input.balance === null || input.allowance === null) return "loading";
    if (input.amount === null) return "amount";
    if (input.paused) return "paused";
    if (!input.cohort.active) return "cohort-inactive";
    if (input.cohort.expired) return "cohort-expired";
    if (input.cohort.staged) return "staged-cohort";
    if (input.balance < input.amount) return "insufficient-usdc";
    return null;
  })();
  return { ...base, blocked };
}
