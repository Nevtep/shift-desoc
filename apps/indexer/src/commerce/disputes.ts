export type DisputeStatus = "open" | "awaiting_ruling" | "resolved" | "cancelled";
export type DisputeOutcome = "none" | "refund_buyer" | "pay_seller" | "policy";
export type DisputeType = "marketplace_order" | "housing_reservation" | "unknown";

export type DisputeRow = { status: DisputeStatus; outcome: DisputeOutcome };

export function disputeTypeLabel(value: number): DisputeType {
  if (value === 0) return "marketplace_order";
  if (value === 1) return "housing_reservation";
  return "unknown";
}

/** CommerceDisputes.DisputeOutcome: 0 NONE, 1 REFUND_BUYER, 2 PAY_SELLER, 3 POLICY (arbitrator refused to rule). */
export function disputeOutcomeLabel(value: number): DisputeOutcome {
  if (value === 1) return "refund_buyer";
  if (value === 2) return "pay_seller";
  if (value === 3) return "policy";
  return "none";
}

/** Evidence rows are append-only and keyed by the log that carried them. */
export const buildEvidenceId = (txHash: string, logIndex: number) => `${txHash.toLowerCase()}:${logIndex}`;

/**
 * Lookup key from the arbitrator's own dispute id back to the commerce dispute (ERC-792 `Ruling`). Dispute ids are unique
 * only per arbitrator and the community can change arbitrator, so the arbitrator is part of the key.
 */
export const buildArbitrationKey = (communityId: number, arbitrator: string, arbitratorDisputeId: bigint) =>
  `${communityId}:${arbitrator.toLowerCase()}:${arbitratorDisputeId}`;

export function summarizeDisputes(rows: DisputeRow[]) {
  const out = { open: 0, awaitingRuling: 0, resolved: 0, cancelled: 0, refunded: 0, paid: 0, policy: 0 };
  for (const r of rows) {
    if (r.status === "awaiting_ruling") out.awaitingRuling += 1;
    else out[r.status] += 1;
    if (r.status === "resolved" && r.outcome === "refund_buyer") out.refunded += 1;
    if (r.status === "resolved" && r.outcome === "pay_seller") out.paid += 1;
    if (r.status === "resolved" && r.outcome === "policy") out.policy += 1;
  }
  return out;
}
