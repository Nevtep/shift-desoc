export type DisputeStatus = "open" | "resolved" | "cancelled";
export type DisputeOutcome = "none" | "refund_buyer" | "pay_seller";
export type DisputeType = "marketplace_order" | "housing_reservation" | "unknown";

export type DisputeRow = { status: DisputeStatus; outcome: DisputeOutcome };

export function disputeTypeLabel(value: number): DisputeType {
  if (value === 0) return "marketplace_order";
  if (value === 1) return "housing_reservation";
  return "unknown";
}

/** CommerceDisputes.DisputeOutcome: 0 NONE, 1 REFUND_BUYER, 2 PAY_SELLER. */
export function disputeOutcomeLabel(value: number): DisputeOutcome {
  if (value === 1) return "refund_buyer";
  if (value === 2) return "pay_seller";
  return "none";
}

export function summarizeDisputes(rows: DisputeRow[]) {
  const out = { open: 0, resolved: 0, cancelled: 0, refunded: 0, paid: 0 };
  for (const r of rows) {
    out[r.status] += 1;
    if (r.status === "resolved" && r.outcome === "refund_buyer") out.refunded += 1;
    if (r.status === "resolved" && r.outcome === "pay_seller") out.paid += 1;
  }
  return out;
}
