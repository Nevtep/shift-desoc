export type RevenueTotalsDto = { distributed: string; treasury: string; positions: string; cohorts: string; spillover: string };

export type RevenueEventDto = {
  id: string;
  kind: "distributed" | "treasury" | "positions" | "cohorts" | "spillover";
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
