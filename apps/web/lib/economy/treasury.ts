export type PolicyEntryDto = { target: string; value: string; enabled: boolean };

export type TreasuryDto = {
  communityId: number;
  policies: { token: PolicyEntryDto[]; destination: PolicyEntryDto[]; vaultAdapter: PolicyEntryDto[]; capBps: PolicyEntryDto[] };
  builds: Array<{ id: string; txKind: string; target: string; value: string; dataHash: string; txHash: string; at: string }>;
};

/** Reasons returned by TreasuryAdapter.validateSpend (bytes32 ASCII, right padded). */
const REASON_LABELS: Record<string, string> = {
  OK: "ok",
  TREASURY_NOT_SET: "treasury vault not set",
  TOKEN_NOT_ALLOWED: "token not allowed",
  DEST_NOT_ALLOWED: "destination not allowed",
  CAP_NOT_SET: "cap not set",
  AMOUNT_EXCEEDS_CAP: "amount exceeds the per-tx cap",
};

export function decodeReason(bytes32: string): string {
  const hex = bytes32.replace(/^0x/, "");
  let text = "";
  for (let i = 0; i + 1 < hex.length; i += 2) {
    const code = parseInt(hex.slice(i, i + 2), 16);
    if (code === 0) break;
    text += String.fromCharCode(code);
  }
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
