export type PolicyEntryDto = { target: string; value: string; enabled: boolean };

/**
 * Indexer projections (SHI-247 S5). The page treats them as history/derived data: a missing field is `null`
 * (unknown), never a fabricated zero or empty list. Custody facts are read on chain (lib/treasury/custody.ts).
 */
export type TreasuryBalance = { token: string; symbol: string | null; decimals: number | null; balance: bigint };
export type TreasuryWindowUsage = {
  token: string;
  windowSpent: bigint;
  /** null means no window limit for this token. */
  windowCap: bigint | null;
  windowStart: number | null;
  windowSeconds: number | null;
};
export type TreasurySummary = {
  communityId: number;
  safe: string | null;
  guard: string | null;
  moduleGuard: string | null;
  timelock: string | null;
  owners: string[] | null;
  threshold: number | null;
  guardInstalled: boolean | null;
  paused: boolean | null;
  pausedUntil: number | null;
  /** "off" = no spend limit configured anywhere; null = the indexer did not say. */
  limits: "off" | TreasuryWindowUsage[] | null;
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
export type TreasuryActivity = { items: ActivityItem[]; nextCursor: string | null };

export type TreasuryPolicy = {
  token: PolicyEntryDto[];
  destination: PolicyEntryDto[];
  vaultAdapter: PolicyEntryDto[];
  capBps: PolicyEntryDto[];
  /** `target:selector` entries registered through `setCallAllowed`. */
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

export function normalizeTreasurySummary(raw: unknown): TreasurySummary | null {
  if (!isRecord(raw)) return null;
  let limits: TreasurySummary["limits"] = null;
  if (raw.limits === "off") limits = "off";
  else if (Array.isArray(raw.limits)) {
    limits = raw.limits.flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const token = str(entry.token);
      const spent = big(entry.windowSpent);
      if (!token || spent === null) return [];
      return [{ token, windowSpent: spent, windowCap: big(entry.windowCap), windowStart: num(entry.windowStart), windowSeconds: num(entry.windowSeconds) }];
    });
  }
  const balances = Array.isArray(raw.balances)
    ? raw.balances.flatMap((entry) => {
        if (!isRecord(entry)) return [];
        const token = str(entry.token);
        const balance = big(entry.balance);
        if (!token || balance === null) return [];
        return [{ token, symbol: str(entry.symbol), decimals: num(entry.decimals), balance }];
      })
    : null;
  return {
    communityId: num(raw.communityId) ?? 0,
    safe: str(raw.safe),
    guard: str(raw.guard),
    moduleGuard: str(raw.moduleGuard),
    timelock: str(raw.timelock),
    owners: Array.isArray(raw.owners) ? raw.owners.filter((o): o is string => typeof o === "string") : null,
    threshold: num(raw.threshold),
    guardInstalled: typeof raw.guardInstalled === "boolean" ? raw.guardInstalled : null,
    paused: typeof raw.paused === "boolean" ? raw.paused : null,
    pausedUntil: num(raw.pausedUntil),
    limits,
    balances,
  };
}

export function normalizeActivity(raw: unknown): TreasuryActivity | null {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return null;
  const items = raw.items.flatMap((entry): ActivityItem[] => {
    if (!isRecord(entry)) return [];
    const kind = (ACTIVITY_KINDS as readonly string[]).includes(String(entry.kind)) ? (entry.kind as ActivityKind) : null;
    const id = str(entry.id);
    if (!kind || !id) return [];
    return [
      {
        id,
        kind,
        at: num(entry.at),
        token: str(entry.token),
        amount: big(entry.amount),
        counterparty: str(entry.counterparty),
        txHash: str(entry.txHash),
        status: str(entry.status),
        eta: num(entry.eta),
        label: str(entry.label),
      },
    ];
  });
  return { items, nextCursor: str(raw.nextCursor) };
}

function entries(v: unknown): PolicyEntryDto[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((e) => {
    if (!isRecord(e)) return [];
    const target = str(e.target);
    if (!target) return [];
    return [{ target, value: String(e.value ?? ""), enabled: e.enabled === true }];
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
