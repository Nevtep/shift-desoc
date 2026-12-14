export type PolicyEntryDto = {
  target: string;
  value: string;
  enabled: boolean;
  /** 4-byte selector of a `setCallAllowed` row (`call` entries only); null for the other kinds. */
  selector: string | null;
};

/**
 * Indexer projections (SHI-247 S5), shaped like the REAL endpoints in apps/indexer/src/economy/safe-treasury-handlers.ts.
 * The page treats them as history/derived data: a missing field is `null` (unknown), never a fabricated zero or empty
 * list. Custody facts are read on chain (lib/treasury/custody.ts).
 */
export type TreasuryBalance = { token: string; symbol: string | null; decimals: number | null; balance: bigint };
/** Per-token window state as the indexer reports it (`limits.tokens[]`). */
export type TreasuryWindowUsage = {
  token: string;
  /** Per-transaction cap in bps of the balance (adapter `capBps`); null when the indexer has none, 0 means no cap. */
  capBps: number | null;
  /** The guard enforces a window for this token (per-token abs cap or the global window bps). */
  windowActive: boolean;
  /** Last window usage the guard reported; null when no limited spend was seen. */
  windowSpent: bigint | null;
  /** null means the indexer has no cap for this token (no limited spend seen yet). */
  windowCap: bigint | null;
};
export type TreasurySummary = {
  communityId: number;
  safe: string | null;
  /** The Safe's transaction guard slot. */
  guard: string | null;
  moduleGuard: string | null;
  /** The adapter's TreasuryPolicyGuard (target of guard admin calls). */
  policyGuard: string | null;
  timelock: string | null;
  owners: string[] | null;
  threshold: number | null;
  guardInstalled: boolean | null;
  paused: boolean | null;
  pausedUntil: number | null;
  /** "off" = no spend limit configured anywhere; null = the indexer did not say. */
  limits: "off" | TreasuryWindowUsage[] | null;
  /** The indexer does not serve balances: always null (unavailable), never a fabricated zero. */
  balances: TreasuryBalance[] | null;
};

export const ACTIVITY_KINDS = ["inflow", "spend", "adminOp", "policy"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
export type ActivityItem = {
  id: string;
  kind: ActivityKind;
  at: number | null;
  token: string | null;
  amount: bigint | null;
  counterparty: string | null;
  txHash: string | null;
  status: string | null;
  eta: number | null;
  label: string | null;
};
/** `nextOffset` is null when the whole merged feed was read (or the total is unknown): no "load more". */
export type TreasuryActivity = { items: ActivityItem[]; total: number | null; nextOffset: number | null };

export type TreasuryPolicy = {
  token: PolicyEntryDto[];
  destination: PolicyEntryDto[];
  vaultAdapter: PolicyEntryDto[];
  capBps: PolicyEntryDto[];
  /** `setCallAllowed` rows: `target` is the callee, `selector` the 4-byte selector. */
  call: PolicyEntryDto[];
};

/** @deprecated kept for the type name used by older callers; the summary is the page's treasury DTO. */
export type TreasuryDto = TreasurySummary;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : null);
const big = (v: unknown): bigint | null => {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === "string" && /^\d+$/.test(v)) return BigInt(v);
  return null;
};
/** ISO timestamp (the indexer serializes Dates) or unix seconds -> unix seconds. */
const seconds = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.length > 0) {
    if (/^\d+$/.test(v)) return Number(v);
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
  }
  return null;
};

function normalizeLimits(raw: unknown): TreasurySummary["limits"] {
  if (!isRecord(raw) || typeof raw.enabled !== "boolean") return null;
  if (!raw.enabled) return "off";
  if (!Array.isArray(raw.tokens) || raw.tokens.length === 0) return null;
  const tokens = raw.tokens.flatMap((entry): TreasuryWindowUsage[] => {
    if (!isRecord(entry)) return [];
    const token = str(entry.token);
    if (!token) return [];
    return [{ token, capBps: num(entry.capBps), windowActive: entry.windowActive === true, windowSpent: big(entry.windowSpent), windowCap: big(entry.windowCap) }];
  });
  return tokens.length > 0 ? tokens : null;
}

export function normalizeTreasurySummary(raw: unknown): TreasurySummary | null {
  if (!isRecord(raw)) return null;
  const safe = isRecord(raw.safe) ? raw.safe : null;
  const pause = isRecord(raw.paused) ? raw.paused : null;
  const pausedUntil = pause ? big(pause.pausedUntil) : null;
  return {
    communityId: num(raw.communityId) ?? 0,
    safe: safe ? str(safe.address) : null,
    guard: safe ? str(safe.guard) : null,
    moduleGuard: safe ? str(safe.moduleGuard) : null,
    policyGuard: safe ? str(safe.policyGuard) : null,
    timelock: safe ? str(safe.timelock) : null,
    owners: safe && Array.isArray(safe.owners) ? safe.owners.filter((o): o is string => typeof o === "string") : null,
    threshold: safe ? num(safe.threshold) : null,
    guardInstalled: safe && typeof safe.guardInstalled === "boolean" ? safe.guardInstalled : null,
    paused: pause && typeof pause.paused === "boolean" ? pause.paused : null,
    pausedUntil: pausedUntil !== null && pausedUntil > 0n ? Number(pausedUntil) : null,
    limits: normalizeLimits(raw.limits),
    balances: null,
  };
}

const ACTIVITY_TYPES: Record<string, ActivityKind> = { inflow: "inflow", spend: "spend", admin_op: "adminOp", policy_change: "policy" };

export function normalizeActivity(raw: unknown): TreasuryActivity | null {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return null;
  const items = raw.items.flatMap((entry): ActivityItem[] => {
    if (!isRecord(entry)) return [];
    const type = String(entry.type);
    const kind = ACTIVITY_TYPES[type];
    const rowId = str(entry.id);
    if (!kind || !rowId) return [];
    const base: ActivityItem = { id: `${type}:${rowId}`, kind, at: seconds(entry.at), token: null, amount: null, counterparty: null, txHash: str(entry.txHash), status: null, eta: null, label: null };
    if (kind === "inflow") return [{ ...base, token: str(entry.token), amount: big(entry.amount), counterparty: str(entry.from), label: str(entry.kind) }];
    if (kind === "spend") return [{ ...base, token: str(entry.token), amount: big(entry.amount), label: str(entry.kind) }];
    if (kind === "adminOp") return [{ ...base, at: seconds(entry.updatedAt), txHash: str(entry.updatedTxHash), status: str(entry.status), eta: num(entry.eta) }];
    const source = str(entry.source);
    const policyKind = str(entry.kind);
    return [{ ...base, counterparty: str(entry.target), label: source && policyKind ? `${source} · ${policyKind}` : policyKind }];
  });
  const total = num(raw.total);
  const next = num(raw.nextOffset);
  return { items, total, nextOffset: total !== null && next !== null && next < total ? next : null };
}

function entries(v: unknown): PolicyEntryDto[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((e) => {
    if (!isRecord(e)) return [];
    const target = str(e.target);
    if (!target) return [];
    return [{ target, value: String(e.value ?? ""), enabled: e.enabled === true, selector: str(e.selector) }];
  });
}

export function normalizePolicy(raw: unknown): TreasuryPolicy | null {
  if (!isRecord(raw) || !isRecord(raw.policies)) return null;
  const p = raw.policies;
  return { token: entries(p.token), destination: entries(p.destination), vaultAdapter: entries(p.vaultAdapter), capBps: entries(p.capBps), call: entries(p.call) };
}

/** Reasons returned by TreasuryAdapter.validateSpend / isSafeTxAllowed (bytes32 ASCII, right padded). */
export const REASON_CODES = [
  "OK",
  "PAUSED",
  "TREASURY_NOT_SET",
  "TOKEN_NOT_ALLOWED",
  "DEST_NOT_ALLOWED",
  "ADAPTER_NOT_ALLOWED",
  "CAP_NOT_SET",
  "AMOUNT_EXCEEDS_CAP",
  "VALUE_NOT_ZERO",
  "OP_NOT_CALL",
  "BAD_CALLDATA",
  "CALL_NOT_ALLOWED",
  "ROUTER_TO_NOT_SAFE",
] as const;

const REASON_LABELS: Record<string, string> = {
  OK: "ok",
  PAUSED: "treasury paused",
  TREASURY_NOT_SET: "treasury vault not set",
  TOKEN_NOT_ALLOWED: "token not allowed",
  DEST_NOT_ALLOWED: "destination not allowed",
  ADAPTER_NOT_ALLOWED: "adapter not allowed",
  CAP_NOT_SET: "cap not set",
  AMOUNT_EXCEEDS_CAP: "amount exceeds the per-tx cap",
  VALUE_NOT_ZERO: "native value is not allowed",
  OP_NOT_CALL: "only plain calls are allowed",
  BAD_CALLDATA: "malformed calldata",
  CALL_NOT_ALLOWED: "call not allowed",
  ROUTER_TO_NOT_SAFE: "router withdrawals must go to the Safe",
};

/** The ASCII reason code of a bytes32 reason (`"DEST_NOT_ALLOWED"`), or "" when empty. */
export function reasonCode(bytes32: string): string {
  const hex = bytes32.replace(/^0x/, "");
  let text = "";
  for (let i = 0; i + 1 < hex.length; i += 2) {
    const code = parseInt(hex.slice(i, i + 2), 16);
    if (code === 0) break;
    text += String.fromCharCode(code);
  }
  return text;
}

export function decodeReason(bytes32: string): string {
  const text = reasonCode(bytes32);
  return REASON_LABELS[text] ?? (text || "unknown");
}

export function formatCapBps(value: string): string {
  const bps = Number(value);
  return `${Number((bps / 100).toFixed(2))}%`;
}

/** cap is a uint16 basis-point value (0..10000). */
export function parseCapBps(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 10_000) throw new Error("Cap must be an integer between 0 and 10000 bps");
  return n;
}
