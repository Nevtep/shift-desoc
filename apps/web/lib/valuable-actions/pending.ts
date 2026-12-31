export type PendingValuableAction = {
  actionId: number;
  title: string;
  proposalRef: string;
  /** Member who proposed it; null when the community authority proposed it. */
  proposer: string | null;
  /** Unix seconds; 0 means the pending action never expires. */
  expiresAt: number;
};

export type PendingState = {
  expired: boolean;
  /** The connected wallet may cancel now: the proposer at any time, anyone once expired. */
  canCancel: boolean;
};

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ZERO_REF = `0x${"0".repeat(64)}`;

export function isZeroRef(ref: unknown): boolean {
  return !ref || String(ref).toLowerCase() === ZERO_REF;
}

/** Normalizes the registry's `pendingProposer` view: the zero address means an authority proposal. */
export function normalizeProposer(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.toLowerCase() === ZERO_ADDRESS) return null;
  return raw;
}

export function describePending(
  item: Pick<PendingValuableAction, "proposer" | "expiresAt">,
  nowSeconds: number,
  account: string | undefined
): PendingState {
  const expired = item.expiresAt !== 0 && nowSeconds >= item.expiresAt;
  const isProposer = Boolean(account && item.proposer && item.proposer.toLowerCase() === account.toLowerCase());
  return { expired, canCancel: Boolean(account) && (isProposer || expired) };
}
