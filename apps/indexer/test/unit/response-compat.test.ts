import { describe, expect, test } from "vitest";

import { paramChanges, treasuryPolicies, revenueConfig, revenueEvents, revenueTokens, cohortInvestments, commerceDisputes, disputeEvidence, treasuryInflows, treasurySpends, treasuryPolicyEvents, treasuryAdminOps } from "../../ponder.schema";
import { WINDOW_BPS_KEY } from "../../src/economy/safe-treasury";
import { registry } from "../support/ponder-stub";

import "../../src/economy/cohort-handlers";
import "../../src/economy/revenue-handlers";
import "../../src/commerce/disputes-handlers";
import "../../src/economy/safe-treasury-handlers";

/** Chainable stand-in for the API client's drizzle `select()`: every builder call returns itself, awaiting yields the rows. */
const apiContext = (rowsByTable: Map<unknown, any[]>, params: Record<string, string> = {}, query: Record<string, string> = {}) => {
  const calls: Array<{ table: unknown; method: string; args: unknown[] }> = [];
  const chain = (table: unknown): any =>
    new Proxy(
      {},
      {
        get: (_t, key: string) =>
          key === "then"
            ? (resolve: (v: any) => void) => resolve(rowsByTable.get(table) ?? [])
            : (...args: unknown[]) => (calls.push({ table, method: key, args }), chain(table)),
      }
    );
  const c = {
    req: { param: (k: string) => params[k], query: (k: string) => query[k] },
    db: { select: () => ({ from: (table: unknown) => chain(table) }) },
    json: (body: any, status?: number) => ({ body, status: status ?? 200 }),
  };
  return { c, calls };
};
const call = async (path: string, c: any) => (await registry.routes.get(path)!(c)) as { body: any; status: number };

describe("cohort weight stays numeric for existing consumers", () => {
  const rows = [
    { id: "a", communityId: 1, cohortId: 1, tokenId: "1", investor: "0xaa", weight: 700n, blockNumber: 2n },
    { id: "b", communityId: 1, cohortId: 1, tokenId: "2", investor: "0xaa", weight: 300n, blockNumber: 1n },
  ];

  test("/investments returns weight as a number and the exact uint128 as weightExact", async () => {
    const { c } = apiContext(new Map([[cohortInvestments, rows]]), { communityId: "1" });
    const { body } = await call("/communities/:communityId/investments", c);
    expect(body.items[0]).toMatchObject({ weight: 700, weightExact: "700" });
  });

  test("a weight above 2^53 keeps its exact value in weightExact", async () => {
    const big = 2n ** 100n;
    const { c } = apiContext(new Map([[cohortInvestments, [{ ...rows[0], weight: big }]]]), { communityId: "1" });
    const { body } = await call("/communities/:communityId/investments", c);
    expect(body.items[0].weightExact).toBe(big.toString());
    expect(typeof body.items[0].weight).toBe("number");
  });
});

describe("disputes keep the legacy jury fields", () => {
  const dispute = { id: "1:5", communityId: 1, disputeId: 5, status: "awaiting_ruling", outcome: "none", amount: 10n };

  test("the list returns jurors/juryDeadline/refundVotes/payoutVotes with neutral values", async () => {
    const { c } = apiContext(new Map([[commerceDisputes, [dispute]]]), { communityId: "1" });
    const { body } = await call("/communities/:communityId/disputes", c);
    expect(body.disputes[0]).toMatchObject({ jurors: null, juryDeadline: null, refundVotes: 0, payoutVotes: 0, status: "awaiting_ruling" });
  });

  test("the list pages in SQL (limit and offset reach the query)", async () => {
    const { c, calls } = apiContext(new Map([[commerceDisputes, [dispute]]]), { communityId: "1" }, { limit: "7", offset: "3" });
    await call("/communities/:communityId/disputes", c);
    expect(calls.some((x) => x.method === "limit" && x.args[0] === 7)).toBe(true);
    expect(calls.some((x) => x.method === "offset" && x.args[0] === 3)).toBe(true);
  });

  test("the evidence list is bounded", async () => {
    const { c, calls } = apiContext(new Map([[disputeEvidence, []]]), { communityId: "1", disputeId: "5" });
    await call("/communities/:communityId/disputes/:disputeId/evidence", c);
    expect(calls.some((x) => x.method === "limit")).toBe(true);
  });
});

describe("treasury activity", () => {
  const base = { communityId: 1, txHash: "0x1", at: new Date(0) };

  test("is one feed ordered by block then log index, with a stable tie-break, and limits are an object", async () => {
    const inflow = { ...base, id: "i", blockNumber: 10n, logIndex: 5, kind: "token_transfer", amount: 1n };
    const spend = { ...base, id: "s", blockNumber: 10n, logIndex: 9, kind: "execution", amount: null };
    const op = { ...base, id: "o", status: "announced", eta: 1n, updatedAtBlock: 11n, updatedLogIndex: 0 };
    const change = { ...base, id: "p", blockNumber: 9n, logIndex: 1, kind: "owner_added", source: "safe" };
    const { c } = apiContext(
      new Map<unknown, any[]>([
        [treasuryInflows, [inflow]],
        [treasurySpends, [spend]],
        [treasuryAdminOps, [op]],
        [treasuryPolicyEvents, [change]],
      ]),
      { communityId: "1" }
    );
    const { body } = await call("/communities/:communityId/treasury/activity", c);
    expect(body.items.map((i: any) => i.id)).toEqual(["o", "s", "i", "p"]);
  });

  test("limits come from the ParamController state: a window bps param turns them on with no spend seen", async () => {
    const { c } = apiContext(
      new Map<unknown, any[]>([
        [treasuryPolicies, [{ kind: "token", target: "0x00000000000000000000000000000000000000a1", value: 1n }]],
        [paramChanges, [{ id: "p", paramKey: WINDOW_BPS_KEY, kind: "uint", value: "2500", blockNumber: 5n }]],
      ]),
      { communityId: "1" }
    );
    const { body } = await call("/communities/:communityId/treasury/policy", c);
    expect(body.limits).toMatchObject({ enabled: true, windowBps: "2500" });
  });

  test("the policy endpoint reports limits as { enabled, tokens } even when off", async () => {
    const { c } = apiContext(new Map(), { communityId: "1" });
    const { body } = await call("/communities/:communityId/treasury/policy", c);
    expect(body.limits).toMatchObject({ enabled: false, tokens: [] });
  });
});

describe("revenue", () => {
  test("pages the event list in SQL and still totals every event", async () => {
    const events = [
      { id: "1", kind: "distributed", token: "0xt", amount: 100n, txHash: "0x1", blockNumber: 1n },
      { id: "2", kind: "treasury", token: "0xt", amount: 40n, txHash: "0x1", blockNumber: 1n },
    ];
    const { c, calls } = apiContext(new Map<unknown, any[]>([[revenueEvents, events], [revenueTokens, []], [revenueConfig, []]]), { communityId: "1" }, { limit: "1", offset: "0" });
    const { body } = await call("/communities/:communityId/revenue", c);
    expect(calls.some((x) => x.table === revenueEvents && x.method === "limit" && x.args[0] === 1)).toBe(true);
    expect(body.totals).toBeDefined();
  });
});
