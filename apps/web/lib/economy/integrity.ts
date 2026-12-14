import type { RevenueDto } from "./revenue";

export type IntegrityStatus = "covered" | "breach" | "unavailable";

/** Green only when `reserve >= totalSupply`; a failed read is never green (S8). */
export function assessIntegrity(input: { reserve: bigint | null; totalSupply: bigint | null }): { status: IntegrityStatus; shortfall: bigint | null } {
  if (input.reserve === null || input.totalSupply === null) return { status: "unavailable", shortfall: null };
  if (input.reserve >= input.totalSupply) return { status: "covered", shortfall: 0n };
  return { status: "breach", shortfall: input.totalSupply - input.reserve };
}

export type Accruals =
  | { state: "unavailable" }
  | { state: "ready"; treasury: bigint; positions: bigint; cohorts: bigint; unclaimedPositions: bigint | null; unclaimedCohorts: bigint | null };

type UnclaimedExtra = { unclaimed?: Record<string, { positions?: string; cohorts?: string }> };

/**
 * Router allocations of the community token as reported by the indexer revenue endpoint. Allocated figures
 * are cumulative; the unclaimed split exists only when the indexer ships it (SHI-320), else it is null.
 */
export function accrualsFromRevenue(revenue: (RevenueDto & UnclaimedExtra) | null, token: string | undefined): Accruals {
  if (!revenue || !token) return { state: "unavailable" };
  const key = token.toLowerCase();
  const totals = Object.entries(revenue.totals ?? {}).find(([k]) => k.toLowerCase() === key)?.[1] as Record<string, string> | undefined;
  const unclaimed = Object.entries(revenue.unclaimed ?? {}).find(([k]) => k.toLowerCase() === key)?.[1];
  return {
    state: "ready",
    treasury: BigInt(totals?.treasury ?? "0"),
    positions: BigInt(totals?.positions ?? "0"),
    cohorts: BigInt(totals?.cohorts ?? "0"),
    unclaimedPositions: unclaimed?.positions !== undefined ? BigInt(unclaimed.positions) : null,
    unclaimedCohorts: unclaimed?.cohorts !== undefined ? BigInt(unclaimed.cohorts) : null,
  };
}

/** Total of the staged-release cohort escrows; null when any escrow read failed. */
export function sumEscrows(balances: Array<bigint | null>): bigint | null {
  let total = 0n;
  for (const b of balances) {
    if (b === null) return null;
    total += b;
  }
  return total;
}

/**
 * Escrow of every staged-release plan `1..next-1`, read in bounded batches. Never silently truncates: more
 * plans than `maxPlans`, or any failed read, is `null` (unavailable) so the total is never understated.
 */
export async function readAllEscrows(
  nextPlanId: bigint,
  readOne: (planId: bigint) => Promise<bigint | null>,
  options: { batchSize?: number; maxPlans?: number } = {}
): Promise<{ plans: number; total: bigint } | null> {
  const batchSize = Math.max(1, options.batchSize ?? 50);
  const maxPlans = options.maxPlans ?? 500;
  const count = nextPlanId > 1n ? nextPlanId - 1n : 0n;
  if (count > BigInt(maxPlans)) return null;
  const plans = Number(count);
  const balances: Array<bigint | null> = [];
  for (let start = 1; start <= plans; start += batchSize) {
    const ids = Array.from({ length: Math.min(batchSize, plans - start + 1) }, (_, i) => BigInt(start + i));
    const batch = await Promise.all(
      ids.map(async (id) => {
        try {
          return await readOne(id);
        } catch {
          return null;
        }
      })
    );
    balances.push(...batch);
    if (batch.includes(null)) return null;
  }
  const total = sumEscrows(balances);
  return total === null ? null : { plans, total };
}
