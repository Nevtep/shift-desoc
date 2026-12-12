import type { ChainEngagement } from "./chain-state";

export type VerifyBlockReason =
  | "not_connected"
  | "checking"
  | "check_failed"
  | "is_participant"
  | "not_juror"
  | "not_pending"
  | "deadline_passed"
  | "already_voted";

export type VerifyEligibility = { allowed: true; reason: null } | { allowed: false; reason: VerifyBlockReason };

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Mirrors the guards of `Engagements.verify` (assigned juror, not the participant, not resolved,
 * before the deadline, not already voted) from the on-chain reads. The contract stays the authority:
 * when the reads are missing or failed the wallet is never reported as allowed.
 *
 * `hasVoted` is null while the `hasJurorVoted` read is pending or unavailable.
 */
export function evaluateVerifyEligibility(input: {
  connected: boolean;
  wallet: string | undefined;
  chain: ChainEngagement | null;
  chainFailed: boolean;
  hasVoted: boolean | null;
  /** The `hasJurorVoted` read failed (as opposed to still pending). */
  voteReadFailed?: boolean;
  nowMs: number;
}): VerifyEligibility {
  const { connected, wallet, chain, chainFailed, hasVoted, voteReadFailed, nowMs } = input;
  if (!connected || !wallet) return { allowed: false, reason: "not_connected" };
  if (!chain) return { allowed: false, reason: chainFailed ? "check_failed" : "checking" };

  if (sameAddress(chain.participant, wallet)) return { allowed: false, reason: "is_participant" };
  if (!chain.jurors.some((j) => sameAddress(j, wallet))) return { allowed: false, reason: "not_juror" };
  if (chain.resolved || chain.status !== "PENDING") return { allowed: false, reason: "not_pending" };
  if (chain.verifyDeadline.getTime() > 0 && nowMs > chain.verifyDeadline.getTime()) {
    return { allowed: false, reason: "deadline_passed" };
  }
  if (hasVoted === null) return { allowed: false, reason: voteReadFailed ? "check_failed" : "checking" };
  if (hasVoted) return { allowed: false, reason: "already_voted" };
  return { allowed: true, reason: null };
}
