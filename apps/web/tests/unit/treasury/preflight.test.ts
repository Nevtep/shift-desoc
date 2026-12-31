import { describe, expect, it, vi } from "vitest";
import { stringToHex, type Address, type Hex } from "viem";

import { preflightRows, type PreflightChain, type PreflightRow } from "../../../lib/treasury/preflight";

const USDC = "0x00000000000000000000000000000000000000c1" as Address;
const ALICE = "0x00000000000000000000000000000000000000d1" as Address;
const BOB = "0x00000000000000000000000000000000000000d2" as Address;
const reason = (s: string) => stringToHex(s, { size: 32 });
const row = (to: Address, amount: bigint): PreflightRow => ({
  inner: { to: USDC, data: "0xa9059cbb" as Hex },
  spend: { token: USDC, amount, recipient: to },
});

function chain(over: Partial<PreflightChain> = {}): PreflightChain & Record<string, ReturnType<typeof vi.fn>> {
  return {
    isSafeTxAllowed: vi.fn(async () => ({ ok: true, reason: reason("OK") })),
    capBps: vi.fn(async () => 0),
    maxSpendPerTx: vi.fn(async () => 0n),
    windowStatus: vi.fn(async () => ({ active: false, windowStart: 0n, windowCap: 0n, windowSpent: 0n })),
    isPaused: vi.fn(async () => false),
    balanceOf: vi.fn(async () => 1000n),
    windowPolicy: vi.fn(async () => ({ abs: 0n, bps: 1000n })),
    ...over,
  } as never;
}

const NOW = 2000;

describe("preflightRows", () => {
  it("passes an allowed spend and enables creation", async () => {
    const c = chain();
    const result = await preflightRows(c, [row(ALICE, 10n)], { now: NOW });
    expect(result.rows[0]).toMatchObject({ ok: true, code: "OK" });
    expect(result.canCreate).toBe(true);
  });

  it("uses the exact static decision isSafeTxAllowed(to, 0, data, Call)", async () => {
    const c = chain();
    await preflightRows(c, [row(ALICE, 10n)], { now: NOW });
    expect(c.isSafeTxAllowed).toHaveBeenCalledWith(USDC, 0n, "0xa9059cbb", 0);
  });

  it("blocks creation with the human reason code when the adapter rejects", async () => {
    const c = chain({ isSafeTxAllowed: vi.fn(async () => ({ ok: false, reason: reason("TOKEN_NOT_ALLOWED") })) });
    const result = await preflightRows(c, [row(ALICE, 10n)], { now: NOW });
    expect(result.rows[0]).toMatchObject({ ok: false, code: "TOKEN_NOT_ALLOWED" });
    expect(result.canCreate).toBe(false);
  });

  it("limits off: reports no cap and no window and never reads maxSpendPerTx", async () => {
    const c = chain();
    const result = await preflightRows(c, [row(ALICE, 10n)], { now: NOW });
    expect(result.rows[0].perTx).toEqual({ kind: "off" });
    expect(result.rows[0].window).toEqual({ kind: "off" });
    expect(c.maxSpendPerTx).not.toHaveBeenCalled();
  });

  it("reads maxSpendPerTx only when capBps > 0", async () => {
    const c = chain({ capBps: vi.fn(async () => 1000), maxSpendPerTx: vi.fn(async () => 500n) });
    const result = await preflightRows(c, [row(ALICE, 10n)], { now: NOW });
    expect(c.maxSpendPerTx).toHaveBeenCalledWith(USDC);
    expect(result.rows[0].perTx).toEqual({ kind: "cap", bps: 1000, max: 500n });
  });

  it("blocks an amount above an active window and shows the window remaining", async () => {
    const c = chain({ windowStatus: vi.fn(async () => ({ active: true, windowStart: 1000n, windowCap: 500n, windowSpent: 200n })) });
    const result = await preflightRows(c, [row(ALICE, 400n)], { now: NOW, windowSeconds: 3600 });
    expect(result.rows[0]).toMatchObject({ ok: false, code: "WINDOW_EXCEEDED" });
    expect(result.rows[0].window).toMatchObject({ kind: "active", remaining: 300n });
    expect(result.canCreate).toBe(false);
  });

  it("accumulates the running window total across rows of a pay-many proposal", async () => {
    const c = chain({ windowStatus: vi.fn(async () => ({ active: true, windowStart: 1000n, windowCap: 500n, windowSpent: 0n })) });
    const result = await preflightRows(c, [row(ALICE, 300n), row(BOB, 300n)], { now: NOW, windowSeconds: 3600 });
    expect(result.rows[0].ok).toBe(true);
    expect(result.rows[1]).toMatchObject({ ok: false, code: "WINDOW_EXCEEDED" });
    expect(result.totals[USDC.toLowerCase()]).toBe(600n);
  });

  it("does not block on the window when it elapsed or never started (it re-baselines on the next spend)", async () => {
    const c = chain({ windowStatus: vi.fn(async () => ({ active: true, windowStart: 0n, windowCap: 0n, windowSpent: 0n })) });
    const result = await preflightRows(c, [row(ALICE, 50n)], { now: NOW, windowSeconds: 3600 });
    expect(result.rows[0].ok).toBe(true);
  });

  it("shows paused for every spend row", async () => {
    const c = chain({ isPaused: vi.fn(async () => true) });
    const result = await preflightRows(c, [row(ALICE, 1n), row(BOB, 1n)], { now: NOW });
    expect(result.rows.map((r) => r.code)).toEqual(["PAUSED", "PAUSED"]);
    expect(result.canCreate).toBe(false);
  });

  it("simulates 'as if the first action already executed' for a pending destination", async () => {
    const c = chain({ isSafeTxAllowed: vi.fn(async () => ({ ok: false, reason: reason("DEST_NOT_ALLOWED") })) });
    const result = await preflightRows(c, [row(BOB, 10n)], { now: NOW, pendingDestinations: [BOB] });
    expect(result.rows[0]).toMatchObject({ ok: true, code: "OK", pendingSimulated: true });
  });

  it("still enforces the per-tx cap for a pending destination", async () => {
    const c = chain({
      isSafeTxAllowed: vi.fn(async () => ({ ok: false, reason: reason("DEST_NOT_ALLOWED") })),
      capBps: vi.fn(async () => 1000),
      maxSpendPerTx: vi.fn(async () => 5n),
    });
    const result = await preflightRows(c, [row(BOB, 10n)], { now: NOW, pendingDestinations: [BOB] });
    expect(result.rows[0]).toMatchObject({ ok: false, code: "AMOUNT_EXCEEDS_CAP" });
  });

  it("does not apply the pending simulation to a different destination", async () => {
    const c = chain({ isSafeTxAllowed: vi.fn(async () => ({ ok: false, reason: reason("DEST_NOT_ALLOWED") })) });
    const result = await preflightRows(c, [row(ALICE, 10n)], { now: NOW, pendingDestinations: [BOB] });
    expect(result.rows[0]).toMatchObject({ ok: false, code: "DEST_NOT_ALLOWED" });
  });

  it("fails closed when a chain read fails: the row is unavailable and creation stays blocked", async () => {
    const c = chain({ isSafeTxAllowed: vi.fn(async () => { throw new Error("rpc"); }) });
    const result = await preflightRows(c, [row(ALICE, 1n)], { now: NOW });
    expect(result.rows[0]).toMatchObject({ ok: false, code: "UNAVAILABLE" });
    expect(result.canCreate).toBe(false);
  });

  it("blocks creation for an empty proposal", async () => {
    const result = await preflightRows(chain(), [], { now: NOW });
    expect(result.canCreate).toBe(false);
  });

  it("applies the static decision only to rows without a spend (allow-destination rows are never simulated)", async () => {
    const c = chain();
    const result = await preflightRows(c, [{ inner: { to: USDC, data: "0x" as Hex } }], { now: NOW });
    expect(result.rows[0].ok).toBe(true);
    expect(c.windowStatus).not.toHaveBeenCalled();
  });

  it("recomputes the per-tx cap against the projected balance after earlier spends (two 100 payments, balance 1000, 10% cap)", async () => {
    const c = chain({ capBps: vi.fn(async () => 1000), maxSpendPerTx: vi.fn(async () => 100n) });
    const result = await preflightRows(c, [row(ALICE, 100n), row(BOB, 100n)], { now: NOW });
    expect(result.rows[0]).toMatchObject({ ok: true, code: "OK" });
    expect(result.rows[1]).toMatchObject({ ok: false, code: "AMOUNT_EXCEEDS_CAP" });
    expect(result.rows[1].perTx).toEqual({ kind: "cap", bps: 1000, max: 90n });
    expect(result.canCreate).toBe(false);
  });

  it("SHI-337: refuses a payment above the balance with every limit off, counting the rows before it", async () => {
    const one = await preflightRows(chain(), [row(ALICE, 1001n)], { now: NOW });
    expect(one.rows[0]).toMatchObject({ ok: false, code: "INSUFFICIENT_BALANCE" });
    expect(one.canCreate).toBe(false);
    const exact = await preflightRows(chain(), [row(ALICE, 600n), row(BOB, 400n)], { now: NOW });
    expect(exact.rows.map((r) => r.code)).toEqual(["OK", "OK"]);
    const over = await preflightRows(chain(), [row(ALICE, 600n), row(BOB, 401n)], { now: NOW });
    expect(over.rows.map((r) => r.code)).toEqual(["OK", "INSUFFICIENT_BALANCE"]);
  });

  it("SHI-337: an approval above the balance is allowed, the payment that uses it is not", async () => {
    const approve: PreflightRow = { inner: { to: USDC, data: "0x095ea7b3" }, spend: { token: USDC, amount: 1001n, staysInSafe: true } };
    const result = await preflightRows(chain(), [approve, row(ALICE, 1001n)], { now: NOW });
    expect(result.rows.map((r) => r.code)).toEqual(["OK", "INSUFFICIENT_BALANCE"]);
  });

  it("fails closed when the chain cannot read the balance", async () => {
    const c = chain({ balanceOf: vi.fn(async () => { throw new Error("rpc"); }) });
    const result = await preflightRows(c, [row(ALICE, 10n)], { now: NOW });
    expect(result.rows[0]).toMatchObject({ ok: false, code: "UNAVAILABLE" });
  });

  it("derives the cap of a never-started window from policy and balance (bps of the balance)", async () => {
    const c = chain({
      windowStatus: vi.fn(async () => ({ active: true, windowStart: 0n, windowCap: 0n, windowSpent: 0n })),
      windowPolicy: vi.fn(async () => ({ abs: 0n, bps: 1000n })),
    });
    const ok = await preflightRows(c, [row(ALICE, 100n)], { now: NOW, windowSeconds: 3600 });
    expect(ok.rows[0].ok).toBe(true);
    const bad = await preflightRows(c, [row(ALICE, 101n)], { now: NOW, windowSeconds: 3600 });
    expect(bad.rows[0]).toMatchObject({ ok: false, code: "WINDOW_EXCEEDED" });
  });

  it("uses the absolute window cap for an expired window and keeps the baseline cap across rows", async () => {
    const c = chain({
      windowStatus: vi.fn(async () => ({ active: true, windowStart: 1n, windowCap: 9999n, windowSpent: 9999n })),
      windowPolicy: vi.fn(async () => ({ abs: 150n, bps: 0n })),
    });
    const result = await preflightRows(c, [row(ALICE, 100n), row(BOB, 100n)], { now: NOW, windowSeconds: 60 });
    expect(result.rows[0].ok).toBe(true);
    expect(result.rows[1]).toMatchObject({ ok: false, code: "WINDOW_EXCEEDED" });
  });

  it("is UNAVAILABLE when the cap of a new window cannot be derived", async () => {
    const c = chain({
      windowStatus: vi.fn(async () => ({ active: true, windowStart: 0n, windowCap: 0n, windowSpent: 0n })),
      windowPolicy: undefined,
    });
    const result = await preflightRows(c, [row(ALICE, 10n)], { now: NOW, windowSeconds: 3600 });
    expect(result.rows[0]).toMatchObject({ ok: false, code: "UNAVAILABLE" });
  });

  it("SHI-337: an approval uses the window like a payment, but the money is still there for the next call", async () => {
    const c = chain({
      balanceOf: vi.fn(async () => 1000n),
      capBps: vi.fn(async () => 5000),
      maxSpendPerTx: vi.fn(async () => 500n),
      windowStatus: vi.fn(async () => ({ active: true, windowStart: BigInt(NOW - 10), windowCap: 900n, windowSpent: 0n })),
    });
    const approve: PreflightRow = { inner: { to: USDC, data: "0x095ea7b3" }, spend: { token: USDC, amount: 450n, staysInSafe: true } };
    const publish: PreflightRow = { inner: { to: ALICE, data: "0x12345678" }, spend: { token: USDC, amount: 450n } };
    const fits = await preflightRows(c, [approve, publish], { now: NOW, windowSeconds: 100 });
    expect(fits.rows.map((r) => r.code)).toEqual(["OK", "OK"]);
    const more = (row: PreflightRow): PreflightRow => ({ ...row, spend: { ...row.spend!, amount: 451n } });
    const over = await preflightRows(c, [more(approve), more(publish)], { now: NOW, windowSeconds: 100 });
    expect(over.rows.map((r) => r.code)).toEqual(["OK", "WINDOW_EXCEEDED"]);
  });
});
