import { APPEAL_WINDOW_MS } from "./appeal-panel";
import { normalizeEngagementStatus } from "./engagement-status";
import { formatResolveExpiredError } from "./resolve-expired";

/** `Engagements.submitAppeal` is participant-only and needs a Rejected engagement. */
export function canSubmitAppeal(params: {
  indexedStatus: string | null | undefined;
  participant: string;
  account: string | undefined;
}): boolean {
  if (!params.account) return false;
  if (normalizeEngagementStatus(params.indexedStatus) !== "REJECTED") return false;
  return params.participant.toLowerCase() === params.account.toLowerCase();
}

/**
 * How many verifiers are missing to draw an appeal panel, 0 when there are enough. The contract draws
 * `panelSize` jurors among the eligible verifiers, leaving out the participant and the original jurors.
 */
export function missingAppealVerifiers(params: {
  eligible: readonly string[];
  originalJurors: readonly string[];
  participant: string;
  panelSize: number;
}): number {
  const excluded = new Set([...params.originalJurors, params.participant].map((a) => a.toLowerCase()));
  const available = params.eligible.filter((a) => !excluded.has(a.toLowerCase())).length;
  return Math.max(0, params.panelSize - available);
}

const APPEAL_REVERTS: Array<[RegExp, string]> = [
  [/only participant|NotAuthorized/i, "Only the participant of this engagement can appeal."],
  [/not.?rejected|must be rejected/i, "Only a rejected engagement can be appealed."],
  [/reason/i, "An appeal needs a reason."],
  [/already|window|appeal/i, "This engagement cannot be appealed (an appeal already exists or the window has closed)."]
];

export function formatAppealError(err: unknown): string {
  const message = formatResolveExpiredError(err);
  // The custom error name is in `message` even when `shortMessage` only names the function.
  const hay = `${message} ${err instanceof Error ? err.message.replace(/The contract function[^\n]*/g, "") : ""}`;
  for (const [pattern, text] of APPEAL_REVERTS) {
    if (pattern.test(hay)) return text;
  }
  return message;
}

/** `Engagements.APPEAL_WINDOW`: a rejection can be appealed for 7 days. An unknown date counts as open. */
export function isAppealWindowOpen(resolvedAt: string | null | undefined, nowMs: number): boolean {
  return !resolvedAt || nowMs <= new Date(resolvedAt).getTime() + APPEAL_WINDOW_MS;
}
