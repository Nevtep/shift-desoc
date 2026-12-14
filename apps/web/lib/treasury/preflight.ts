import type { Address, Hex } from "viem";

import { reasonCode } from "../economy/treasury";
import { deriveWindowState, derivePerTxState, type PerTxState, type WindowState, type WindowStatusRaw } from "./limits";

/** Reads the pre-flight needs. All are view calls on the TreasuryAdapter / TreasuryPolicyGuard. */
export type PreflightChain = {
  /** `TreasuryAdapter.isSafeTxAllowed(to, value, data, operation)`: the exact static decision. */
  isSafeTxAllowed(to: Address, value: bigint, data: Hex, operation: number): Promise<{ ok: boolean; reason: Hex }>;
  capBps(token: Address): Promise<number>;
  maxSpendPerTx(token: Address): Promise<bigint>;
  /** `TreasuryPolicyGuard.windowStatus(token)`. */
  windowStatus(token: Address): Promise<WindowStatusRaw>;
  /** `TreasuryPolicyGuard.isPaused()`. */
  isPaused(): Promise<boolean>;
};

export type PreflightRow = {
  /** What the Safe will execute. */
  inner: { to: Address; data: Hex };
  /** The token outflow this row causes (absent for allowlist rows and inflow-only rows). */
  spend?: { token: Address; amount: bigint; recipient?: Address };
};

export type RowCode = "OK" | "PAUSED" | "WINDOW_EXCEEDED" | "UNAVAILABLE" | (string & {});

export type RowResult = {
  ok: boolean;
  code: RowCode;
  perTx: PerTxState | null;
  window: WindowState | null;
  /** true when a DEST_NOT_ALLOWED decision was recomputed as if the batched allowlist action already executed. */
  pendingSimulated: boolean;
};

export type PreflightResult = {
  rows: RowResult[];
  canCreate: boolean;
  /** Running outflow total per lowercase token address. */
  totals: Record<string, bigint>;
};

const CALL = 0;

export async function preflightRows(
  chain: PreflightChain,
  rows: readonly PreflightRow[],
  opts: { now: number; windowSeconds?: number | null; pendingDestinations?: readonly Address[] }
): Promise<PreflightResult> {
  const pending = new Set((opts.pendingDestinations ?? []).map((a) => a.toLowerCase()));
  const totals: Record<string, bigint> = {};
  const results: RowResult[] = [];

  let paused: boolean | null = null;
  try {
    paused = await chain.isPaused();
  } catch {
    paused = null;
  }

  for (const row of rows) {
    if (paused === null) {
      results.push({ ok: false, code: "UNAVAILABLE", perTx: null, window: null, pendingSimulated: false });
      continue;
    }
    if (paused) {
      results.push({ ok: false, code: "PAUSED", perTx: null, window: null, pendingSimulated: false });
      continue;
    }
    try {
      results.push(await evaluateRow(chain, row, totals, pending, opts));
    } catch {
      results.push({ ok: false, code: "UNAVAILABLE", perTx: null, window: null, pendingSimulated: false });
    }
  }

  return { rows: results, canCreate: results.length > 0 && results.every((r) => r.ok), totals };
}

async function evaluateRow(
  chain: PreflightChain,
  row: PreflightRow,
  totals: Record<string, bigint>,
  pending: Set<string>,
  opts: { now: number; windowSeconds?: number | null }
): Promise<RowResult> {
  const decision = await chain.isSafeTxAllowed(row.inner.to, 0n, row.inner.data, CALL);
  let code: RowCode = decision.ok ? "OK" : reasonCode(decision.reason) || "UNAVAILABLE";
  let pendingSimulated = false;
  const recipient = row.spend?.recipient;
  if (!decision.ok && code === "DEST_NOT_ALLOWED" && recipient && pending.has(recipient.toLowerCase())) {
    // Recompute the static decision as if the first (allowlist) action already executed: only the cap check is left.
    code = "OK";
    pendingSimulated = true;
  }

  const spend = row.spend;
  if (!spend) return { ok: code === "OK", code, perTx: null, window: null, pendingSimulated };

  // Per-tx cap: only when capBps > 0 (capBps == 0 means no limit and maxSpendPerTx is never read).
  const bps = await chain.capBps(spend.token);
  let perTx: PerTxState = derivePerTxState(bps, null);
  if (bps > 0) {
    const max = await chain.maxSpendPerTx(spend.token);
    perTx = derivePerTxState(bps, max);
    if (code === "OK" && spend.amount > max) code = "AMOUNT_EXCEEDS_CAP";
  }

  // Window: only when active.
  const raw = await chain.windowStatus(spend.token);
  const key = spend.token.toLowerCase();
  const before = totals[key] ?? 0n;
  totals[key] = before + spend.amount;
  let window = deriveWindowState(raw, opts.windowSeconds ?? null, opts.now);
  if (window.kind === "active" && window.remaining !== null) {
    if (code === "OK" && before + spend.amount > window.remaining) code = "WINDOW_EXCEEDED";
    window = { ...window, remaining: window.remaining > before ? window.remaining - before : 0n };
  }
  return { ok: code === "OK", code, perTx, window, pendingSimulated };
}
