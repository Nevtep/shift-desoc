export type PolicyKind = "token" | "destination" | "vaultAdapter" | "capBps" | "call" | "unknown";

export type PolicyRow = { kind: PolicyKind; target: string; value: bigint };

export type PolicyEntry = { target: string; value: bigint; enabled: boolean; /** `call` policies only: the allowed function selector. */ selector?: string };

const KIND_BY_LABEL: Record<string, PolicyKind> = {
  TOKEN: "token",
  DEST: "destination",
  ADAPTER: "vaultAdapter",
  CAP_BPS: "capBps",
  CALL: "call",
};

/** TreasuryAdapter stores the kind as a right-padded ASCII bytes32 (e.g. bytes32("CAP_BPS")). */
export function decodePolicyKind(bytes32: string): PolicyKind {
  const hex = bytes32.replace(/^0x/, "");
  let label = "";
  for (let i = 0; i + 1 < hex.length; i += 2) {
    const code = parseInt(hex.slice(i, i + 2), 16);
    if (code === 0) break;
    label += String.fromCharCode(code);
  }
  return KIND_BY_LABEL[label] ?? "unknown";
}

/** `setCallAllowed` packs the 4-byte selector and the flag as `(selector << 1) | allowed`. */
export function decodeCallValue(value: bigint): { selector: string; allowed: boolean } {
  const selector = `0x${(value >> 1n).toString(16).padStart(8, "0")}`;
  return { selector, allowed: (value & 1n) === 1n };
}

export const buildPolicyId = (communityId: number, kind: PolicyKind, target: string, selector?: string) =>
  selector ? `${communityId}:${kind}:${target.toLowerCase()}:${selector}` : `${communityId}:${kind}:${target.toLowerCase()}`;

export function groupPolicies(rows: PolicyRow[]): Record<Exclude<PolicyKind, "unknown">, PolicyEntry[]> {
  const out: Record<Exclude<PolicyKind, "unknown">, PolicyEntry[]> = { token: [], destination: [], vaultAdapter: [], capBps: [], call: [] };
  for (const row of rows) {
    if (row.kind === "unknown") continue;
    if (row.kind === "call") {
      const { selector, allowed } = decodeCallValue(row.value);
      out.call.push({ target: row.target, value: row.value, enabled: allowed, selector });
      continue;
    }
    out[row.kind].push({ target: row.target, value: row.value, enabled: row.value > 0n });
  }
  return out;
}
