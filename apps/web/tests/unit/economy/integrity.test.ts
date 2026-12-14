import { describe, expect, it, vi } from "vitest";

import { accrualsFromRevenue, assessIntegrity, readAllEscrows, sumEscrows } from "../../../lib/economy/integrity";

describe("assessIntegrity (S8)", () => {
  it("is covered when reserve equals supply (edge) or exceeds it", () => {
    expect(assessIntegrity({ reserve: 100n, totalSupply: 100n })).toEqual({ status: "covered", shortfall: 0n });
    expect(assessIntegrity({ reserve: 101n, totalSupply: 100n })).toEqual({ status: "covered", shortfall: 0n });
    expect(assessIntegrity({ reserve: 0n, totalSupply: 0n })).toEqual({ status: "covered", shortfall: 0n });
  });

  it("is a breach one unit below supply and reports the shortfall", () => {
    expect(assessIntegrity({ reserve: 99n, totalSupply: 100n })).toEqual({ status: "breach", shortfall: 1n });
    expect(assessIntegrity({ reserve: 0n, totalSupply: 5n })).toEqual({ status: "breach", shortfall: 5n });
  });

  it("is unavailable, never green, when a chain read failed", () => {
    expect(assessIntegrity({ reserve: null, totalSupply: 100n })).toEqual({ status: "unavailable", shortfall: null });
    expect(assessIntegrity({ reserve: 100n, totalSupply: null })).toEqual({ status: "unavailable", shortfall: null });
  });
});

describe("accrualsFromRevenue", () => {
  const dto = (totals: Record<string, Record<string, string>>, extra: Record<string, unknown> = {}) =>
    ({ communityId: 1, treasury: null, tokens: [], events: [], totals, ...extra }) as never;

  it("is unavailable when the indexer did not answer: no fabricated zero", () => {
    expect(accrualsFromRevenue(null, "0xT")).toEqual({ state: "unavailable" });
  });

  it("reads the router allocations of the community token (case-insensitive)", () => {
    const d = dto({ "0xt": { distributed: "100", treasury: "40", positions: "30", cohorts: "20", spillover: "10" } });
    expect(accrualsFromRevenue(d, "0xT")).toEqual({ state: "ready", treasury: 40n, positions: 30n, cohorts: 20n, unclaimedPositions: null, unclaimedCohorts: null });
  });

  it("uses the unclaimed figures when the indexer reports them, otherwise marks them unavailable", () => {
    const d = dto({ "0xt": { treasury: "1", positions: "30", cohorts: "20" } }, { unclaimed: { "0xt": { positions: "12", cohorts: "5" } } });
    expect(accrualsFromRevenue(d, "0xt")).toMatchObject({ unclaimedPositions: 12n, unclaimedCohorts: 5n });
  });

  it("treats a token without router events as zero allocations (a real, indexed empty history)", () => {
    expect(accrualsFromRevenue(dto({}), "0xt")).toMatchObject({ state: "ready", treasury: 0n, positions: 0n, cohorts: 0n });
  });
});

describe("sumEscrows", () => {
  it("adds staged-release escrow balances and flags a failed read as unavailable", () => {
    expect(sumEscrows([1n, 2n])).toBe(3n);
    expect(sumEscrows([])).toBe(0n);
    expect(sumEscrows([1n, null])).toBeNull();
  });
});

describe("readAllEscrows (bounded batches, never truncates silently)", () => {
  it("reads every plan beyond 25 in batches no larger than the batch size", async () => {
    let inflight = 0;
    let peak = 0;
    const read = vi.fn(async (id: bigint) => {
      inflight += 1;
      peak = Math.max(peak, inflight);
      await Promise.resolve();
      inflight -= 1;
      return id;
    });
    const out = await readAllEscrows(61n, read, { batchSize: 10, maxPlans: 200 });
    expect(read).toHaveBeenCalledTimes(60);
    expect(peak).toBeLessThanOrEqual(10);
    expect(out).toEqual({ plans: 60, total: (60n * 61n) / 2n });
  });

  it("is unavailable (null) when the plan count exceeds the read limit instead of dropping plans", async () => {
    const read = vi.fn(async () => 1n);
    expect(await readAllEscrows(502n, read, { batchSize: 10, maxPlans: 500 })).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("is unavailable when any single read fails", async () => {
    const read = async (id: bigint) => {
      if (id === 3n) throw new Error("rpc");
      return 1n;
    };
    expect(await readAllEscrows(5n, read, { batchSize: 2, maxPlans: 100 })).toBeNull();
  });

  it("zero plans is a real zero total", async () => {
    expect(await readAllEscrows(1n, async () => 1n, { batchSize: 2, maxPlans: 100 })).toEqual({ plans: 0, total: 0n });
  });
});
