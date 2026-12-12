const ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const STATUSES = new Set(["PENDING", "APPROVED", "REJECTED", "REVOKED"]);

export type PersonFilterResult =
  | { ok: true; participant?: string; juror?: string; pendingReview: boolean; status?: string }
  | { ok: false; error: string };

/**
 * Query validation for `GET /engagements` person filters (SHI-192). Addresses compare case-insensitively, so
 * they are returned lowercase. `pendingReview=true` means: assigned to `juror`, no decision yet, engagement PENDING.
 */
export function parsePersonFilters(query: {
  participant?: string;
  juror?: string;
  pendingReview?: string;
  status?: string;
}): PersonFilterResult {
  const out: { participant?: string; juror?: string; pendingReview: boolean; status?: string } = { pendingReview: false };
  if (query.participant !== undefined && query.participant !== "") {
    if (!ADDRESS.test(query.participant)) return { ok: false, error: "invalid participant address" };
    out.participant = query.participant.toLowerCase();
  }
  if (query.juror !== undefined && query.juror !== "") {
    if (!ADDRESS.test(query.juror)) return { ok: false, error: "invalid juror address" };
    out.juror = query.juror.toLowerCase();
  }
  if (query.pendingReview !== undefined && query.pendingReview !== "") {
    if (query.pendingReview !== "true" && query.pendingReview !== "false") {
      return { ok: false, error: "pendingReview must be true or false" };
    }
    out.pendingReview = query.pendingReview === "true";
  }
  if (out.pendingReview && !out.juror) return { ok: false, error: "pendingReview requires juror" };
  if (query.status !== undefined && query.status !== "") {
    const status = query.status.toUpperCase();
    if (!STATUSES.has(status)) return { ok: false, error: "invalid status" };
    out.status = status;
  }
  return { ok: true, ...out };
}
