/** Optional spend limits (SHI-244 D4): OFF by default. Pure derivations over guard/adapter reads. */

export type WindowStatusRaw = { active: boolean; windowStart: bigint; windowCap: bigint; windowSpent: bigint };

export type WindowState =
  | { kind: "off" }
  | { kind: "unknown" }
  | {
      kind: "active";
      /** false until the first spend of the window baselines it. */
      started: boolean;
      /** true when the stored window elapsed; the next spend re-baselines it. */
      expired: boolean;
      spent: bigint;
      cap: bigint;
      /** null when the cap of the next/baselined window is not known yet. */
      remaining: bigint | null;
      percentUsed: number;
      startedAt: number;
      resetAt: number | null;
    };

export type PerTxState = { kind: "off" } | { kind: "unknown" } | { kind: "cap"; bps: number; max: bigint | null };

export type TokenLimits = { perTx: PerTxState; window: WindowState };

/** `raw === null` means the read failed: unknown, never a fabricated zero. */
export function deriveWindowState(raw: WindowStatusRaw | null, windowSeconds: number | null, now: number): WindowState {
  if (raw === null) return { kind: "unknown" };
  if (!raw.active) return { kind: "off" };
  const startedAt = Number(raw.windowStart);
  const started = startedAt > 0;
  const resetAt = started && windowSeconds ? startedAt + windowSeconds : null;
  const expired = started && resetAt !== null && now >= resetAt;
  const usable = started && !expired;
  const percentUsed = usable && raw.windowCap > 0n ? Math.min(100, Number((raw.windowSpent * 100n) / raw.windowCap)) : usable && raw.windowSpent > 0n ? 100 : 0;
  return {
    kind: "active",
    started,
    expired,
    spent: raw.windowSpent,
    cap: raw.windowCap,
    remaining: usable ? (raw.windowCap > raw.windowSpent ? raw.windowCap - raw.windowSpent : 0n) : null,
    percentUsed,
    startedAt,
    resetAt,
  };
}

/**
 * Window usage as the indexer reports it: the last guard-reported (spent, cap) pair without the window start, so no
 * reset time and no expiry can be derived. Null spent or cap is unknown, never zero.
 */
export function deriveIndexedWindowState(spent: bigint | null, cap: bigint | null): WindowState {
  if (spent === null || cap === null) return { kind: "unknown" };
  const percentUsed = cap > 0n ? Math.min(100, Number((spent * 100n) / cap)) : spent > 0n ? 100 : 0;
  return { kind: "active", started: true, expired: false, spent, cap, remaining: cap > spent ? cap - spent : 0n, percentUsed, startedAt: 0, resetAt: null };
}

/** `capBps == 0` means no per-tx cap. */
export function derivePerTxState(capBps: number | null, max: bigint | null): PerTxState {
  if (capBps === null) return { kind: "unknown" };
  if (capBps === 0) return { kind: "off" };
  return { kind: "cap", bps: capBps, max };
}

export function summarizeLimits(tokens: readonly TokenLimits[]): "off" | "active" | "unknown" {
  let unknown = false;
  for (const t of tokens) {
    if (t.perTx.kind === "cap" || t.window.kind === "active") return "active";
    if (t.perTx.kind === "unknown" || t.window.kind === "unknown") unknown = true;
  }
  return unknown ? "unknown" : "off";
}
