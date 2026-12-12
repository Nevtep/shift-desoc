import type { ChainEngagement } from "./chain-state";

export type VoteEligibility =
  | { ok: true }
  | { ok: false; reason: "disconnected" | "unknown" | "participant" | "not-juror" | "already-voted" | "not-pending" | "deadline-passed" };

export const VOTE_BLOCK_MESSAGES: Record<Exclude<VoteEligibility, { ok: true }>["reason"], string> = {
  disconnected: "Connect a wallet to verify.",
  unknown: "Could not check on-chain whether this wallet can vote. Try again; nothing is assumed.",
  participant: "A participant cannot verify their own engagement.",
  "not-juror": "This wallet is not an assigned juror for this engagement.",
  "already-voted": "This wallet already voted on this engagement.",
  "not-pending": "This engagement is no longer pending, so it cannot be verified.",
  "deadline-passed": "The verification window has ended."
};

/**
 * Mirrors the `Engagements.verify` guards (participant, assigned juror, resolved, deadline, already voted) from the
 * chain read. Anything it cannot read yields `unknown`, never `ok`; the contract remains the authority.
 */
export function evaluateVoteEligibility(params: {
  account: string | undefined;
  chain: ChainEngagement | null | undefined;
  hasVoted: boolean | undefined;
  nowMs: number;
}): VoteEligibility {
  const { account, chain, hasVoted, nowMs } = params;
  if (!account) return { ok: false, reason: "disconnected" };
  if (!chain) return { ok: false, reason: "unknown" };
  const me = account.toLowerCase();
  if (chain.participant.toLowerCase() === me) return { ok: false, reason: "participant" };
  if (!chain.jurors.some((j) => j.toLowerCase() === me)) return { ok: false, reason: "not-juror" };
  if (chain.resolved || chain.status !== "PENDING") return { ok: false, reason: "not-pending" };
  if (nowMs > chain.verifyDeadline.getTime()) return { ok: false, reason: "deadline-passed" };
  if (hasVoted === undefined) return { ok: false, reason: "unknown" };
  if (hasVoted) return { ok: false, reason: "already-voted" };
  return { ok: true };
}
