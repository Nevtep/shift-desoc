import { normalizeEngagementStatus } from "./engagement-status";
import type { ChainEngagement } from "./chain-state";

/**
 * `Engagements.resolveExpired` requires Pending status and `block.timestamp > verifyDeadline`.
 * The indexer does not project the deadline, so it comes from the chain read; the indexed status
 * must also be PENDING so already-resolved engagements never show the action.
 */
export function isResolvableExpired(
  indexedStatus: string | null | undefined,
  chain: ChainEngagement | null | undefined,
  nowMs: number
): boolean {
  if (normalizeEngagementStatus(indexedStatus) !== "PENDING") return false;
  if (!chain || chain.status !== "PENDING" || chain.resolved) return false;
  const deadline = chain.verifyDeadline.getTime();
  return deadline > 0 && nowMs > deadline;
}

const REVERT_EXPLANATIONS: Array<[RegExp, string]> = [
  [/verification deadline not reached/i, "The verification window has not ended yet, so this engagement cannot be resolved as expired."],
  [/engagement not pending/i, "This engagement is no longer pending."],
  [/engagement already resolved/i, "This engagement is already resolved."],
  [/invalid engagement id/i, "This engagement does not exist on-chain."]
];

export function formatResolveExpiredError(err: unknown): string {
  const short = (err as { shortMessage?: unknown } | null)?.shortMessage;
  const message = typeof short === "string" && short ? short : err instanceof Error ? err.message : String(err);
  if (/user rejected|user denied/i.test(message)) return "The transaction was cancelled in the wallet.";
  for (const [pattern, text] of REVERT_EXPLANATIONS) {
    if (pattern.test(message)) return text;
  }
  return message.replace(/execution reverted: ?/i, "");
}
