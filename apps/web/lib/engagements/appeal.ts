import { APPEAL_WINDOW_MS } from "./appeal-panel";
import { normalizeEngagementStatus } from "./engagement-status";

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

/** Last moment to appeal a rejection (`Engagements.APPEAL_WINDOW`); null when its date is unknown. */
export function appealUntil(resolvedAt: string | null | undefined): Date | null {
  return resolvedAt ? new Date(new Date(resolvedAt).getTime() + APPEAL_WINDOW_MS) : null;
}
