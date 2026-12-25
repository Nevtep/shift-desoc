/**
 * Revenue event kinds the indexer reports (SHI-333). `withdrawn` is treasury money taken out of the router;
 * `project` repeats a sale tagged with a project (already counted in `distributed`), with the project id in `extra`.
 */
export const REVENUE_KINDS = ["distributed", "treasury", "positions", "cohorts", "withdrawn", "project"] as const;
export type RevenueKind = (typeof REVENUE_KINDS)[number];

export type RevenueTotalsDto = Record<RevenueKind, string>;

export type RevenueEventDto = {
  id: string;
  kind: RevenueKind;
  /** Project id for `project` events. */
  extra?: string | null;
  token: string;
  amount: string;
  txHash: string;
  blockNumber: string;
  at: string;
};

export type RevenueDto = {
  communityId: number;
  treasury: string | null;
  tokens: Array<{ token: string; supported: boolean }>;
  totals: Record<string, RevenueTotalsDto>;
  events: RevenueEventDto[];
};

export type ClaimKind = "position" | "investment";

export const CLAIM_FUNCTION: Record<ClaimKind, "claimPosition" | "claimInvestment"> = {
  position: "claimPosition",
  investment: "claimInvestment",
};

export const CLAIMABLE_FUNCTION: Record<ClaimKind, "getClaimablePosition" | "getClaimableInvestment"> = {
  position: "getClaimablePosition",
  investment: "getClaimableInvestment",
};

export function parseClaimKind(value: unknown): ClaimKind {
  if (value === "position" || value === "investment") return value;
  throw new Error("Claim kind must be position or investment");
}

/** `RevenueRouter.routeRevenue(token, amount, projectId)`: no project means an untagged sale (0). */
export function routeRevenueArgs(v: { token: unknown; amount: unknown; projectId: unknown }): unknown[] {
  return [v.token, v.amount, (v.projectId as bigint | undefined) ?? 0n];
}
