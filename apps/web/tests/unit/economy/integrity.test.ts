import { describe, expect, it } from "vitest";

import { accrualsFromRevenue, assessIntegrity, sumEscrows } from "../../../lib/economy/integrity";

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
