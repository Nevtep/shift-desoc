import { describe, expect, it } from "vitest";

import { deriveWindowState, derivePerTxState, summarizeLimits } from "../../../lib/treasury/limits";

describe("deriveWindowState", () => {
  it("is off when the guard reports the window inactive (limits are optional and off by default)", () => {
    expect(deriveWindowState({ active: false, windowStart: 0n, windowCap: 0n, windowSpent: 0n }, 3600, 2000)).toEqual({ kind: "off" });
  });

  it("is unknown when the read failed, never a fabricated zero", () => {
    expect(deriveWindowState(null, 3600, 2000)).toEqual({ kind: "unknown" });
  });

  it("derives spent, remaining, percent and reset time for an active window", () => {
    const state = deriveWindowState({ active: true, windowStart: 1000n, windowCap: 500n, windowSpent: 200n }, 3600, 2000);
    expect(state).toEqual({ kind: "active", started: true, expired: false, spent: 200n, cap: 500n, remaining: 300n, percentUsed: 40, startedAt: 1000, resetAt: 4600 });
  });

  it("marks an elapsed window: remaining is unknown until the next spend re-baselines it", () => {
    const state = deriveWindowState({ active: true, windowStart: 1000n, windowCap: 500n, windowSpent: 200n }, 3600, 5000);
    expect(state).toMatchObject({ kind: "active", expired: true, remaining: null, resetAt: 4600 });
  });

  it("marks a window that never started", () => {
    expect(deriveWindowState({ active: true, windowStart: 0n, windowCap: 0n, windowSpent: 0n }, 3600, 5000)).toMatchObject({
      kind: "active",
      started: false,
      remaining: null,
      percentUsed: 0,
    });
  });

  it("keeps the reset time null when the window length is unknown and clamps percent to 100", () => {
    const state = deriveWindowState({ active: true, windowStart: 10n, windowCap: 100n, windowSpent: 250n }, null, 20);
    expect(state).toMatchObject({ kind: "active", resetAt: null, percentUsed: 100, remaining: 0n });
  });
});

describe("derivePerTxState", () => {
  it("treats capBps == 0 as no per-tx limit", () => {
    expect(derivePerTxState(0, 0n)).toEqual({ kind: "off" });
  });
  it("is a cap when capBps > 0", () => {
    expect(derivePerTxState(2500, 1000n)).toEqual({ kind: "cap", bps: 2500, max: 1000n });
  });
  it("is unknown when the cap could not be read", () => {
    expect(derivePerTxState(null, null)).toEqual({ kind: "unknown" });
  });
});

describe("summarizeLimits", () => {
  const off = { perTx: { kind: "off" }, window: { kind: "off" } } as const;
  it("is off only when every token has every limit off", () => {
    expect(summarizeLimits([off, off])).toBe("off");
    expect(summarizeLimits([])).toBe("off");
  });
  it("is active when any limit is on", () => {
    expect(summarizeLimits([off, { perTx: { kind: "cap", bps: 100, max: 1n }, window: { kind: "off" } }])).toBe("active");
  });
  it("is unknown when something is unreadable and nothing is active", () => {
    expect(summarizeLimits([off, { perTx: { kind: "unknown" }, window: { kind: "off" } }])).toBe("unknown");
  });
});

import { deriveIndexedWindowState } from "../../../lib/treasury/limits";

describe("deriveIndexedWindowState (indexer usage: no window start)", () => {
  it("unknown cap or spend is never turned into zero", () => {
    expect(deriveIndexedWindowState(null, null)).toEqual({ kind: "unknown" });
    expect(deriveIndexedWindowState(5n, null)).toEqual({ kind: "unknown" });
  });
  it("derives spent, cap, remaining and percent", () => {
    expect(deriveIndexedWindowState(300n, 1000n)).toMatchObject({ kind: "active", spent: 300n, cap: 1000n, remaining: 700n, percentUsed: 30, resetAt: null });
  });
  it("clamps overspend", () => {
    expect(deriveIndexedWindowState(2000n, 1000n)).toMatchObject({ remaining: 0n, percentUsed: 100 });
  });
});
