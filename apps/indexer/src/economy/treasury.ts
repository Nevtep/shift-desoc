export type PolicyKind = "token" | "destination" | "vaultAdapter" | "capBps" | "unknown";

export type PolicyRow = { kind: PolicyKind; target: string; value: bigint };

export type PolicyEntry = { target: string; value: bigint; enabled: boolean };

const KIND_BY_LABEL: Record<string, PolicyKind> = {
  TOKEN: "token",
  DEST: "destination",
  ADAPTER: "vaultAdapter",
  CAP_BPS: "capBps",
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

export const buildPolicyId = (communityId: number, kind: PolicyKind, target: string) =>
  `${communityId}:${kind}:${target.toLowerCase()}`;

export function groupPolicies(rows: PolicyRow[]): Record<Exclude<PolicyKind, "unknown">, PolicyEntry[]> {
  const out: Record<Exclude<PolicyKind, "unknown">, PolicyEntry[]> = { token: [], destination: [], vaultAdapter: [], capBps: [] };
  for (const row of rows) {
    if (row.kind === "unknown") continue;
    out[row.kind].push({ target: row.target, value: row.value, enabled: row.value > 0n });
  }
  return out;
}
