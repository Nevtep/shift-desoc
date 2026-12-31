import { isAddress } from "viem";

export type AddressEntryStatus = "ok" | "invalid" | "duplicate" | "already_verifier" | "banned";

export type AddressEntry = { raw: string; address: string; status: AddressEntryStatus };

/**
 * Parses pasted addresses (one per line or CSV). Addresses are lowercased; the status tells the form
 * why a row cannot be added (format, repeated in the paste, already a verifier, banned).
 */
export function parseAddressInput(
  text: string,
  context: { existing: Set<string>; banned: Set<string> }
): { entries: AddressEntry[]; okAddresses: string[] } {
  const seen = new Set<string>();
  const entries: AddressEntry[] = [];
  for (const token of text.split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean)) {
    const address = token.toLowerCase();
    let status: AddressEntryStatus;
    if (!isAddress(token, { strict: false })) status = "invalid";
    else if (seen.has(address)) status = "duplicate";
    else if (context.banned.has(address)) status = "banned";
    else if (context.existing.has(address)) status = "already_verifier";
    else status = "ok";
    if (status !== "invalid") seen.add(address);
    entries.push({ raw: token, address, status });
  }
  return { entries, okAddresses: entries.filter((e) => e.status === "ok").map((e) => e.address) };
}

export type VerifierPowerRow = { address: string; power: bigint };

export type VerifierDiffRow = {
  address: string;
  kind: "added" | "changed" | "removed" | "unchanged";
  oldPower: bigint;
  newPower: bigint;
};

export type VerifierDiff = {
  rows: VerifierDiffRow[];
  totalBefore: bigint;
  totalAfter: bigint;
  removed: string[];
  resultingCount: number;
  hasChanges: boolean;
};

const sum = (rows: VerifierPowerRow[]) => rows.reduce((acc, r) => acc + r.power, 0n);

/**
 * Diff between the current eligible roster and the roster the admin wants after `setVerifierSet`.
 * Anything current that is missing from `desired` is Removed: the contract burns its power to zero.
 */
export function computeVerifierDiff(current: VerifierPowerRow[], desired: VerifierPowerRow[]): VerifierDiff {
  const now = new Map(current.map((r) => [r.address.toLowerCase(), r.power]));
  const next = new Map(desired.map((r) => [r.address.toLowerCase(), r.power]));
  const rows: VerifierDiffRow[] = [];

  for (const [address, newPower] of next) {
    const oldPower = now.get(address) ?? 0n;
    const kind = !now.has(address) ? "added" : oldPower === newPower ? "unchanged" : "changed";
    rows.push({ address, kind, oldPower, newPower });
  }
  for (const [address, oldPower] of now) {
    if (!next.has(address)) rows.push({ address, kind: "removed", oldPower, newPower: 0n });
  }

  return {
    rows,
    totalBefore: sum(current),
    totalAfter: sum(desired),
    removed: rows.filter((r) => r.kind === "removed").map((r) => r.address),
    resultingCount: next.size,
    hasChanges: rows.some((r) => r.kind !== "unchanged")
  };
}

/** Required panel size when the resulting roster cannot fill it (submissions would revert), else null. */
export function panelShortfall(eligibleAfter: number, required: number | null): number | null {
  return required !== null && eligibleAfter < required ? required : null;
}

export const REASON_MAX_LENGTH = 200;

/** The contract stores `reasonCID` as a string in events only: a CID or a short text, never empty. */
export function validateReason(reason: string): "required" | "too_long" | null {
  const trimmed = reason.trim();
  if (!trimmed) return "required";
  return trimmed.length > REASON_MAX_LENGTH ? "too_long" : null;
}

export type VerifierAdminAction =
  | { kind: "setSet"; set: VerifierPowerRow[]; reason: string }
  | { kind: "adjust"; address: string; power: bigint; reason: string }
  | { kind: "revoke"; address: string; reason: string }
  | { kind: "ban"; addresses: string[]; reason: string }
  | { kind: "unban"; address: string; reason: string };

export type VerifierElectionCall = {
  functionName: "setVerifierSet" | "adjustVerifierPower" | "banVerifiers" | "unbanVerifier";
  args: readonly unknown[];
};

/** Canonical VerifierElection call for an admin action; also the payload governance prefills (SHI-137). */
export function buildVerifierCall(action: VerifierAdminAction): VerifierElectionCall {
  const reason = action.reason.trim();
  switch (action.kind) {
    case "setSet": {
      if (action.set.length === 0) throw new Error("The verifier set needs at least one verifier.");
      if (action.set.some((r) => r.power <= 0n)) throw new Error("Every verifier power must be greater than zero.");
      if (new Set(action.set.map((r) => r.address.toLowerCase())).size !== action.set.length) {
        throw new Error("Verifier addresses must not repeat.");
      }
      return {
        functionName: "setVerifierSet",
        args: [action.set.map((r) => r.address), action.set.map((r) => r.power), reason]
      };
    }
    case "adjust":
      return { functionName: "adjustVerifierPower", args: [action.address, action.power, reason] };
    case "revoke":
      return { functionName: "adjustVerifierPower", args: [action.address, 0n, reason] };
    case "ban":
      return { functionName: "banVerifiers", args: [action.addresses, reason] };
    case "unban":
      return { functionName: "unbanVerifier", args: [action.address, reason] };
  }
}

const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

/**
 * Human-readable proposal text for a VerifierElection call: a one-line headline, the diff for
 * full-set replacements, and the reason. Used as the governance proposal title and body.
 */
export function describeVerifierCall(call: VerifierElectionCall, diff?: VerifierDiff): string {
  const reason = String(call.args[call.args.length - 1] ?? "");
  const lines: string[] = [];
  switch (call.functionName) {
    case "setVerifierSet": {
      const addresses = call.args[0] as string[];
      lines.push(`Replace the whole verifier set with ${addresses.length} verifier(s).`);
      lines.push("Anyone currently eligible who is not listed loses all voting power.");
      if (diff) {
        const list = (kind: VerifierDiffRow["kind"]) => diff.rows.filter((r) => r.kind === kind);
        for (const [label, kind] of [["Added", "added"], ["Changed", "changed"], ["Removed", "removed"]] as const) {
          const rows = list(kind);
          if (rows.length) {
            lines.push(`${label}: ${rows.map((r) => (kind === "changed" ? `${short(r.address)} (${r.oldPower} -> ${r.newPower})` : kind === "added" ? `${short(r.address)} (${r.newPower})` : short(r.address))).join(", ")}`);
          }
        }
      }
      break;
    }
    case "adjustVerifierPower": {
      const [address, power] = call.args as [string, bigint];
      lines.push(power === 0n ? `Revoke voting power of ${short(address)}.` : `Set voting power of ${short(address)} to ${power}.`);
      break;
    }
    case "banVerifiers": {
      const addresses = call.args[0] as string[];
      lines.push(`Ban ${addresses.length} verifier${addresses.length === 1 ? "" : "s"}: ${addresses.map(short).join(", ")}.`);
      break;
    }
    case "unbanVerifier":
      lines.push(`Unban verifier ${short(call.args[0] as string)}.`);
      break;
  }
  lines.push(`Reason: ${reason}`);
  return lines.join("\n");
}

export function explainVerifierRevert(err: unknown): string {
  const short = (err as { shortMessage?: unknown } | null)?.shortMessage;
  const message = typeof short === "string" && short ? short : err instanceof Error ? err.message : String(err);
  if (/user rejected|user denied/i.test(message)) return "The transaction was cancelled in the wallet.";
  if (/AccessManagedUnauthorized|restricted|not authorized/i.test(message)) {
    return "The connected wallet is not authorized to call this function on the community's AccessManager.";
  }
  return message.replace(/execution reverted: ?/i, "");
}
