import { describe, expect, it } from "vitest";

import { normalizeActivity, normalizePolicy, normalizeTreasurySummary } from "../../../lib/economy/treasury";

const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
const T = "0x00000000000000000000000000000000000000c1";

const realSafe = { address: A, guard: B, moduleGuard: B, policyGuard: T, timelock: A, owners: [A, B], threshold: 2, guardInstalled: true, modules: [B] };
const offLimits = { enabled: false, windowBps: "0", windowSeconds: "2592000", tokens: [] };

describe("normalizeTreasurySummary (real GET /communities/:id/treasury)", () => {
  it("returns null for a non-object payload (unavailable, never an empty treasury)", () => {
    expect(normalizeTreasurySummary(null)).toBeNull();
    expect(normalizeTreasurySummary("x")).toBeNull();
  });

  it("maps the nested safe object, the paused object and limits off", () => {
    const s = normalizeTreasurySummary({
      communityId: 4,
      policies: {},
      builds: [],
      safe: realSafe,
      paused: { paused: false, pausedUntil: "0", by: null },
      limits: offLimits,
    });
    expect(s).toMatchObject({ safe: A, guard: B, moduleGuard: B, policyGuard: T, timelock: A, owners: [A, B], threshold: 2, guardInstalled: true, paused: false, limits: "off" });
    expect(s?.pausedUntil).toBeNull();
    expect(s?.balances).toBeNull(); // the indexer does not serve balances: unavailable, never zero
  });

  it("safe null (no Safe registered) keeps custody facts unknown", () => {
    const s = normalizeTreasurySummary({ communityId: 4, safe: null, paused: { paused: false, pausedUntil: "0", by: null }, limits: offLimits });
    expect(s).toMatchObject({ safe: null, owners: null, threshold: null, guardInstalled: null, policyGuard: null });
  });

  it("maps an active pause with its expiry", () => {
    const s = normalizeTreasurySummary({ communityId: 4, safe: null, paused: { paused: true, pausedUntil: "2000", by: A }, limits: offLimits });
    expect(s).toMatchObject({ paused: true, pausedUntil: 2000 });
  });

  it("keeps missing facts null instead of fabricating zero or empty", () => {
    const s = normalizeTreasurySummary({ communityId: 4 });
    expect(s).toMatchObject({ safe: null, owners: null, threshold: null, paused: null, pausedUntil: null, limits: null, balances: null });
  });

  it("maps per-token window usage; null spent/cap stay null and windowActive is kept", () => {
    const s = normalizeTreasurySummary({
      communityId: 4,
      limits: {
        enabled: true,
        windowBps: "1000",
        windowSeconds: "3600",
        tokens: [
          { token: T, capBps: "500", windowAbs: "0", windowActive: true, windowSpent: "200", windowCap: "500" },
          { token: A, capBps: null, windowAbs: "0", windowActive: true, windowSpent: null, windowCap: null },
          { token: B, capBps: null, windowAbs: "0", windowActive: false, windowSpent: null, windowCap: null },
        ],
      },
    });
    expect(s?.limits).toEqual([
      { token: T, capBps: 500, windowActive: true, windowSpent: 200n, windowCap: 500n },
      { token: A, capBps: null, windowActive: true, windowSpent: null, windowCap: null },
      { token: B, capBps: null, windowActive: false, windowSpent: null, windowCap: null },
    ]);
  });

  it("enabled limits without a readable token list is unknown, not off", () => {
    expect(normalizeTreasurySummary({ communityId: 4, limits: { enabled: true, windowBps: "1", windowSeconds: "1", tokens: [] } })?.limits).toBeNull();
    expect(normalizeTreasurySummary({ communityId: 4, limits: { windowBps: "0" } })?.limits).toBeNull();
  });
});

describe("normalizeActivity (real GET /treasury/activity)", () => {
  it("maps the four item types, ISO timestamps and offset pagination", () => {
    const a = normalizeActivity({
      communityId: 4,
      total: 10,
      nextOffset: 4,
      items: [
        { type: "inflow", id: "i1", kind: "revenue_share", token: T, amount: "10", from: B, to: A, txHash: "0xabc", blockNumber: "5", logIndex: 1, at: "1970-01-01T00:16:40.000Z" },
        { type: "spend", id: "s1", kind: "limited", token: T, amount: "7", windowSpent: "7", windowCap: "100", txHash: "0xdef", blockNumber: "4", logIndex: 0, at: "1970-01-01T00:16:50.000Z" },
        { type: "admin_op", id: "4:0xop", opHash: "0xop", status: "announced", eta: "2000", announcedAt: "1970-01-01T00:16:40.000Z", updatedAt: "1970-01-01T00:18:20.000Z", updatedTxHash: "0x123", blockNumber: "3", logIndex: 2 },
        { type: "policy_change", id: "0x9:1", source: "adapter", kind: "token", target: T, value: "1", txHash: "0x999", blockNumber: "2", logIndex: 1, at: "1970-01-01T00:17:00.000Z" },
        { type: "wat", id: "x" },
      ],
    });
    expect(a?.items.map((i) => i.kind)).toEqual(["inflow", "spend", "adminOp", "policy"]);
    expect(a?.items[0]).toMatchObject({ amount: 10n, token: T, counterparty: B, at: 1000, txHash: "0xabc", label: "revenue_share" });
    expect(a?.items[1]).toMatchObject({ amount: 7n, label: "limited" });
    expect(a?.items[2]).toMatchObject({ eta: 2000, status: "announced", txHash: "0x123", at: 1100 });
    expect(a?.items[3]).toMatchObject({ counterparty: T, label: "adapter · token" });
    expect(new Set(a?.items.map((i) => i.id)).size).toBe(4);
    expect(a?.total).toBe(10);
    expect(a?.nextOffset).toBe(4);
  });

  it("nextOffset is null once the whole feed was read", () => {
    expect(normalizeActivity({ total: 2, nextOffset: 2, items: [] })?.nextOffset).toBeNull();
    expect(normalizeActivity({ items: [] })?.nextOffset).toBeNull(); // no total: cannot tell, no load-more
  });

  it("returns null for an invalid payload", () => {
    expect(normalizeActivity(undefined)).toBeNull();
    expect(normalizeActivity({ items: "no" })).toBeNull();
  });
});

describe("normalizePolicy (real GET /treasury/policy)", () => {
  it("maps entries, call selectors and ignores the limits key", () => {
    const p = normalizePolicy({
      communityId: 4,
      limits: offLimits,
      policies: {
        token: [{ target: T, value: "1", enabled: true }],
        destination: [],
        vaultAdapter: [],
        capBps: [{ target: T, value: "0", enabled: false }],
        call: [{ target: A, value: "1", enabled: true, selector: "0x1e9a6950" }],
      },
    });
    expect(p?.token).toHaveLength(1);
    expect(p?.call[0]).toMatchObject({ target: A, selector: "0x1e9a6950", enabled: true });
    expect(p?.capBps[0]).toMatchObject({ target: T, enabled: false, selector: null });
  });
  it("returns null for an invalid payload", () => {
    expect(normalizePolicy({})).toBeNull();
  });
});
