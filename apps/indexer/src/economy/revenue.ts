export type RevenueEventKind =
  | "distributed"
  | "treasury"
  | "positions"
  | "cohorts"
  /** Treasury share pulled out of the router (`TreasuryWithdrawn`); never revenue. */
  | "withdrawn"
  /** Sales of a project's offers (`ProjectRevenueRouted`): already counted in `distributed`, shown per project. */
  | "project";

export type RevenueEventRow = { kind: RevenueEventKind; token: string; amount: bigint; txHash?: string };

export type RevenueTotals = Record<RevenueEventKind, bigint>;

const emptyTotals = (): RevenueTotals => ({
  distributed: 0n,
  treasury: 0n,
  positions: 0n,
  cohorts: 0n,
  withdrawn: 0n,
  project: 0n,
});

/**
 * Per-token totals of everything the router distributed and where each allocation went.
 *
 * A `treasury` row only counts as revenue when its transaction also holds a `distributed` row for the same
 * token. An orphan one is a `withdrawTreasury` of a deployment that re-emitted `TreasuryAllocated` (SHI-320 S2),
 * so it is reported as `withdrawn`. Rows without a `txHash` are taken at face value.
 */
export function summarizeRevenue(events: RevenueEventRow[]): Record<string, RevenueTotals> {
  const distributedIn = new Set<string>();
  for (const event of events) {
    if (event.kind === "distributed" && event.txHash) distributedIn.add(`${event.txHash.toLowerCase()}:${event.token.toLowerCase()}`);
  }
  const out: Record<string, RevenueTotals> = {};
  for (const event of events) {
    const token = event.token.toLowerCase();
    out[token] ??= emptyTotals();
    const orphan =
      event.kind === "treasury" && event.txHash !== undefined && !distributedIn.has(`${event.txHash.toLowerCase()}:${token}`);
    out[token][orphan ? "withdrawn" : event.kind] += event.amount;
  }
  return out;
}
