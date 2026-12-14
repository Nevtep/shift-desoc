import { describe, expect, it } from "vitest";

import { normalizeActivity, normalizePolicy, normalizeTreasurySummary } from "../../../lib/economy/treasury";

const A = "0x00000000000000000000000000000000000000a1";
const T = "0x00000000000000000000000000000000000000c1";

describe("normalizeTreasurySummary", () => {
  it("returns null for a non-object payload (unavailable, never an empty treasury)", () => {
    expect(normalizeTreasurySummary(null)).toBeNull();
    expect(normalizeTreasurySummary("x")).toBeNull();
  });

  it("maps the GET /communities/:id/treasury shape", () => {
    const s = normalizeTreasurySummary({
      communityId: 4,
      safe: A,
      guard: A,
      moduleGuard: A,
      timelock: A,
      owners: [A],
      threshold: 1,
      guardInstalled: true,
      paused: false,
      pausedUntil: null,
      limits: "off",
      balances: [{ token: T, symbol: "USDC", decimals: 6, balance: "1500000" }],
    });
    expect(s).toMatchObject({ safe: A, owners: [A], threshold: 1, limits: "off", paused: false });
    expect(s?.balances).toEqual([{ token: T, symbol: "USDC", decimals: 6, balance: 1500000n }]);
  });

  it("keeps missing facts null instead of fabricating zero or empty", () => {
    const s = normalizeTreasurySummary({ communityId: 4 });
    expect(s).toMatchObject({ safe: null, owners: null, threshold: null, paused: null, limits: null, balances: null });
  });

  it("maps per-token window usage as bigint, with a nullable cap meaning no limit for that token", () => {
    const s = normalizeTreasurySummary({ communityId: 4, limits: [{ token: T, windowSpent: "200", windowCap: "500", windowStart: 1000, windowSeconds: 3600 }, { token: A, windowSpent: "0", windowCap: null }] });
    expect(s?.limits).toEqual([
      { token: T, windowSpent: 200n, windowCap: 500n, windowStart: 1000, windowSeconds: 3600 },
      { token: A, windowSpent: 0n, windowCap: null, windowStart: null, windowSeconds: null },
    ]);
  });

  it("drops a malformed balance rather than reading it as zero", () => {
    const s = normalizeTreasurySummary({ communityId: 4, balances: [{ token: T, balance: "abc" }, { token: A, balance: "5" }] });
    expect(s?.balances).toEqual([{ token: A, symbol: null, decimals: null, balance: 5n }]);
  });
});

describe("normalizeActivity", () => {
  it("maps paginated items and the cursor", () => {
    const a = normalizeActivity({
      items: [
        { id: "1", kind: "inflow", at: 1000, token: T, amount: "10", counterparty: A, txHash: "0xabc" },
        { id: "2", kind: "adminOp", at: 1100, status: "announced", eta: 2000 },
        { id: "3", kind: "wat", at: 1 },
      ],
      nextCursor: "c2",
    });
    expect(a?.items.map((i) => i.kind)).toEqual(["inflow", "adminOp"]);
    expect(a?.items[0]).toMatchObject({ amount: 10n, token: T });
    expect(a?.items[1]).toMatchObject({ eta: 2000, status: "announced" });
    expect(a?.nextCursor).toBe("c2");
  });
  it("returns null for an invalid payload", () => {
    expect(normalizeActivity(undefined)).toBeNull();
    expect(normalizeActivity({ items: "no" })).toBeNull();
  });
});

describe("normalizePolicy", () => {
  it("maps entries and keeps unset caps off", () => {
    const p = normalizePolicy({
      policies: {
        token: [{ target: T, value: "1", enabled: true }],
        destination: [],
        vaultAdapter: [],
        capBps: [{ target: T, value: "0", enabled: false }],
        call: [{ target: `${A}:0x1e9a6950`, value: "1", enabled: true }],
      },
    });
    expect(p?.token).toHaveLength(1);
    expect(p?.call).toHaveLength(1);
    expect(p?.capBps[0]).toMatchObject({ target: T, enabled: false });
  });
  it("tolerates the pre-SHI-247 shape without call entries", () => {
    const p = normalizePolicy({ policies: { token: [], destination: [], vaultAdapter: [], capBps: [] } });
    expect(p?.call).toEqual([]);
  });
  it("returns null for an invalid payload", () => {
    expect(normalizePolicy({})).toBeNull();
  });
});
