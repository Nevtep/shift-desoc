export type RevenueEventKind = "distributed" | "treasury" | "positions" | "cohorts" | "spillover";

export type RevenueEventRow = { kind: RevenueEventKind; token: string; amount: bigint };

export type RevenueTotals = Record<RevenueEventKind, bigint>;

/** Per-token totals of everything the router distributed and where each allocation went. */
export function summarizeRevenue(events: RevenueEventRow[]): Record<string, RevenueTotals> {
  const out: Record<string, RevenueTotals> = {};
  for (const event of events) {
    const token = event.token.toLowerCase();
    out[token] ??= { distributed: 0n, treasury: 0n, positions: 0n, cohorts: 0n, spillover: 0n };
    out[token][event.kind] += event.amount;
  }
  return out;
}
