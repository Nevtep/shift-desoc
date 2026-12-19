import { encodeAbiParameters, keccak256, toBytes } from "viem";

const ZERO = "0x0000000000000000000000000000000000000000";
const lower = (v: string) => v.toLowerCase();

// --- custody (treasury_safe) ---------------------------------------------------------------------------------------

export type SafeState = {
  communityId: number;
  /** Null until the registry reports the Safe as `treasuryVault` (the guard can be announced first). */
  safe: string | null;
  /** Guard slot of the Safe (`ChangedGuard`). */
  guard: string | null;
  moduleGuard: string | null;
  /** The community's TreasuryPolicyGuard, from `TreasuryAdapter.GuardSet`. */
  policyGuard: string | null;
  timelock: string | null;
  owners: string[];
  threshold: bigint;
  /** Both Safe slots hold the policy guard (the wizard installs both, SHI-245). */
  guardInstalled: boolean;
  modules: string[];
};

export type SafeEvent =
  | {
      kind: "registered";
      communityId: number;
      safe: string;
      owners: string[];
      threshold: bigint;
      /** Snapshot of the Safe's storage at registration; when absent the previous Safe's values carry over (same Safe only). */
      guard?: string | null;
      moduleGuard?: string | null;
      modules?: string[];
    }
  | { kind: "ownerAdded"; owner: string }
  | { kind: "ownerRemoved"; owner: string }
  | { kind: "thresholdChanged"; threshold: bigint }
  | { kind: "guardChanged"; guard: string }
  | { kind: "moduleGuardChanged"; moduleGuard: string }
  | { kind: "moduleEnabled"; module: string }
  | { kind: "moduleDisabled"; module: string }
  | { kind: "policyGuardSet"; guard: string; communityId?: number }
  | { kind: "timelockBound"; timelock: string };

const withInstalled = (s: SafeState): SafeState => ({
  ...s,
  guardInstalled: !!s.policyGuard && s.policyGuard !== ZERO && s.guard === s.policyGuard && s.moduleGuard === s.policyGuard,
});

export function reduceSafe(current: SafeState | null, event: SafeEvent): SafeState {
  if (event.kind === "registered") {
    // Slots and modules belong to one Safe: a different Safe registered later (migration) starts clean. The policy guard
    // and the timelock belong to the community's adapter, so they survive.
    const sameSafe = !current?.safe || current.safe === lower(event.safe);
    return withInstalled({
      communityId: event.communityId,
      safe: lower(event.safe),
      guard: event.guard !== undefined ? (event.guard ? lower(event.guard) : null) : sameSafe ? current?.guard ?? null : null,
      moduleGuard: event.moduleGuard !== undefined ? (event.moduleGuard ? lower(event.moduleGuard) : null) : sameSafe ? current?.moduleGuard ?? null : null,
      policyGuard: current?.policyGuard ?? null,
      timelock: current?.timelock ?? null,
      owners: event.owners.map(lower),
      threshold: event.threshold,
      guardInstalled: false,
      modules: event.modules !== undefined ? event.modules.map(lower) : sameSafe ? current?.modules ?? [] : [],
    });
  }
  if (event.kind === "policyGuardSet" && !current) {
    if (event.communityId === undefined) throw new Error("treasury event out of order: no Safe registered yet");
    return withInstalled({
      communityId: event.communityId,
      safe: null,
      guard: null,
      moduleGuard: null,
      policyGuard: lower(event.guard),
      timelock: null,
      owners: [],
      threshold: 0n,
      guardInstalled: false,
      modules: [],
    });
  }
  if (!current) throw new Error("treasury event out of order: no Safe registered yet");
  switch (event.kind) {
    case "ownerAdded":
      return current.owners.includes(lower(event.owner)) ? current : { ...current, owners: [...current.owners, lower(event.owner)] };
    case "ownerRemoved":
      return { ...current, owners: current.owners.filter((o) => o !== lower(event.owner)) };
    case "thresholdChanged":
      return { ...current, threshold: event.threshold };
    case "guardChanged":
      return withInstalled({ ...current, guard: lower(event.guard) });
    case "moduleGuardChanged":
      return withInstalled({ ...current, moduleGuard: lower(event.moduleGuard) });
    case "moduleEnabled":
      return current.modules.includes(lower(event.module)) ? current : { ...current, modules: [...current.modules, lower(event.module)] };
    case "moduleDisabled":
      return { ...current, modules: current.modules.filter((m) => m !== lower(event.module)) };
    case "policyGuardSet":
      return withInstalled({ ...current, policyGuard: lower(event.guard) });
    case "timelockBound":
      return { ...current, timelock: lower(event.timelock) };
  }
}

// --- pause (treasury_pause) ----------------------------------------------------------------------------------------

export type TreasuryPauseState = { paused: boolean; until: bigint; by: string };

/** Guardian pause with auto-expiry (SHI-246): `until` is the on-chain expiry, so the state is time dependent. */
export function reduceTreasuryPause(
  _current: TreasuryPauseState | null,
  event: { kind: "paused"; by: string; until: bigint } | { kind: "unpaused"; by: string }
): TreasuryPauseState {
  return event.kind === "paused"
    ? { paused: true, until: event.until, by: lower(event.by) }
    : { paused: false, until: 0n, by: lower(event.by) };
}

export const isPausedAt = (state: TreasuryPauseState | null, nowSeconds: bigint): boolean =>
  !!state && state.paused && state.until > nowSeconds;

// --- announce-then-execute admin ops (treasury_admin_op) -----------------------------------------------------------

export type AdminOpState = { communityId: number; opHash: string; status: "announced" | "executed" | "cancelled"; eta: bigint };

export const buildAdminOpId = (communityId: number, opHash: string) => `${communityId}:${lower(opHash)}`;

export function reduceAdminOp(
  current: AdminOpState | null,
  event: { kind: "announced"; communityId: number; opHash: string; eta: bigint } | { kind: "executed" } | { kind: "cancelled" }
): AdminOpState {
  if (event.kind === "announced") {
    return { communityId: event.communityId, opHash: lower(event.opHash), status: "announced", eta: event.eta };
  }
  if (!current) throw new Error("admin op event out of order: nothing announced yet");
  if (current.status !== "announced") return current; // a terminal state never flips
  return { ...current, status: event.kind };
}

// --- spends and limits ---------------------------------------------------------------------------------------------

/** Same token and amount in one transaction is one movement, whichever handler saw it first (transfer or guard). */
export const buildSpendId = (txHash: string, token: string, amount: bigint) => `${lower(txHash)}:${lower(token)}:${amount}`;

/** The guard reports a zero cap when no limit applies to the token: that is "no limit", never "a cap of zero". */
export const normalizeWindowCap = (cap: bigint): bigint | null => (cap === 0n ? null : cap);

const walkCauses = (error: unknown): Array<{ name?: string; message?: string }> => {
  const chain: Array<{ name?: string; message?: string }> = [];
  for (let e: any = error, i = 0; e && i < 6; e = e.cause, i += 1) chain.push(e);
  return chain;
};

/**
 * True when a contract read failed because the target does not implement the function (revert or empty return data),
 * which is the answer "this is not a Safe". Transport errors (timeouts, rate limits) are NOT this: they must be rethrown
 * so Ponder retries instead of recording wrong custody facts.
 */
export const isNotAContractFunction = (error: unknown): boolean =>
  walkCauses(error).some(
    (e) =>
      e.name === "ContractFunctionRevertedError" ||
      e.name === "ContractFunctionZeroDataError" ||
      e.name === "AbiDecodingZeroDataError" ||
      /returned no data|zero data/i.test(String(e.message ?? ""))
  );

export type LimitPolicy = { kind: string; target: string; value: bigint };
export type SpendPoint = { token: string; windowSpent: bigint | null; windowCap: bigint | null; at: number };
/** A ParamController uint change as stored in `param_changes`. */
export type ParamPoint = { paramKey: string; value: string; blockNumber: bigint; id: string };

// Safe v1.5.0 storage slots (keccak256 of the names used by GuardManager / ModuleManager).
export const GUARD_STORAGE_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
export const MODULE_GUARD_STORAGE_SLOT = "0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947";

// ParamController keys the TreasuryPolicyGuard reads (contracts/modules/TreasuryPolicyGuard.sol).
export const WINDOW_BPS_KEY = keccak256(toBytes("TREASURY_WINDOW_BPS"));
export const WINDOW_SECONDS_KEY = keccak256(toBytes("TREASURY_WINDOW_SECONDS"));
export const windowAbsParamKey = (token: string) =>
  keccak256(encodeAbiParameters([{ type: "string" }, { type: "address" }], ["TREASURY_WINDOW_ABS", token as `0x${string}`]));
const DEFAULT_WINDOW_SECONDS = 2_592_000n; // 30 days, the guard's default

export type TokenLimit = {
  token: string;
  /** Adapter per-transaction cap (basis points of the pre-spend balance); null when unset. */
  capBps: bigint | null;
  /** Per-token absolute window cap param; 0 when unset. */
  windowAbs: bigint;
  /** The guard enforces a window for this token (abs > 0 or the global window bps > 0). */
  windowActive: boolean;
  /** Last window usage the guard reported for the token. */
  windowSpent: bigint | null;
  windowCap: bigint | null;
};

export type LimitsView = { enabled: boolean; windowBps: bigint; windowSeconds: bigint; tokens: TokenLimit[] };

/**
 * Spend limits are OFF by default (owner decision D4). The guard's window is controlled by ParamController state
 * (`TREASURY_WINDOW_BPS`, per-token `TREASURY_WINDOW_ABS`) and the adapter's per-token `capBps`, so "enabled" is derived
 * from that state, never from whether a limited spend happened to be seen. Spends only fill in the last window usage.
 */
export function deriveLimits(policies: LimitPolicy[], spends: SpendPoint[], params: ParamPoint[] = []): LimitsView {
  const latest = (key: string): bigint => {
    let best: ParamPoint | null = null;
    for (const p of params) {
      if (p.paramKey.toLowerCase() !== key.toLowerCase()) continue;
      if (!best || p.blockNumber > best.blockNumber || (p.blockNumber === best.blockNumber && p.id > best.id)) best = p;
    }
    return best ? BigInt(best.value) : 0n;
  };
  const windowBps = latest(WINDOW_BPS_KEY);
  const windowSeconds = latest(WINDOW_SECONDS_KEY) || DEFAULT_WINDOW_SECONDS;
  const byToken = new Map<string, TokenLimit & { at: number }>();
  const slot = (token: string) => {
    const key = lower(token);
    if (!byToken.has(key)) byToken.set(key, { token: key, capBps: null, windowAbs: 0n, windowActive: false, windowSpent: null, windowCap: null, at: -1 });
    return byToken.get(key)!;
  };
  for (const p of policies) {
    if (p.kind === "token" && p.value > 0n) slot(p.target);
    if (p.kind === "capBps" && p.value > 0n) slot(p.target).capBps = p.value;
  }
  for (const s of spends) {
    if (s.windowCap === null || s.windowCap === 0n) continue; // 0 = no limit (the guard reports (amount, 0, 0) when off)
    const entry = slot(s.token);
    if (s.at >= entry.at) {
      entry.windowSpent = s.windowSpent;
      entry.windowCap = s.windowCap;
      entry.at = s.at;
    }
  }
  for (const entry of byToken.values()) {
    entry.windowAbs = latest(windowAbsParamKey(entry.token));
    entry.windowActive = entry.windowAbs > 0n || windowBps > 0n;
  }
  const tokens = [...byToken.values()].map(({ at: _at, ...rest }) => rest);
  const enabled = windowBps > 0n || tokens.some((t) => t.capBps !== null || t.windowActive);
  return { enabled, windowBps, windowSeconds, tokens };
}
