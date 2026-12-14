export type VerifierStatus = "ACTIVE" | "BANNED" | "NOT_ELIGIBLE";

export type VerifierRosterItem = {
  verifier: string;
  power: string;
  shareBps: number;
  status: VerifierStatus;
  banReasonCid: string | null;
  lastEventName: string;
  lastEventTxHash: string;
  lastEventBlock: string;
  updatedAt: string;
  /** SHI-302: vote accuracy against the final outcome. Absent when the indexer does not provide it. */
  reputation?: unknown;
};

export type VerifierRoster = {
  communityId: number;
  summary: { verifiers: number; eligibleVerifiers: number; bannedVerifiers: number; totalPower: string };
  items: VerifierRosterItem[];
};

export type VerifierHistoryEvent = {
  id: string;
  kind: "GRANTED" | "REVOKED" | "POWER_ADJUSTED" | "SET_UPDATED" | "BANNED" | "UNBANNED";
  amount: string | null;
  oldPower: string | null;
  newPower: string | null;
  reasonCid: string | null;
  txHash: string;
  blockNumber: string;
  occurredAt: string;
};

export type VerifierDetail = {
  communityId: number;
  verifier: string;
  item: VerifierRosterItem | null;
  history: VerifierHistoryEvent[];
  /** SHI-302 S7: `{votes, matches, missed, accuracyBps}`; absent when the indexer does not provide it. */
  reputation?: unknown;
};

/** Largest panel any active Valuable Action asks for; null when there is no active action. */
export function requiredVerifiersFromPanelSizes(panelSizes: number[]): number | null {
  const valid = panelSizes.filter((n) => Number.isFinite(n) && n > 0);
  return valid.length ? Math.max(...valid) : null;
}

export function formatShare(shareBps: number): string {
  return `${(shareBps / 100).toFixed(shareBps % 100 === 0 ? 0 : 2)}%`;
}

export function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

export function communityVerifiersPath(communityId: number | string): string {
  return `/communities/${communityId}/verifiers`;
}
