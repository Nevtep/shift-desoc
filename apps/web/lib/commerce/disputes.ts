export type DisputeStatus = "open" | "awaiting_ruling" | "resolved" | "cancelled";
export type DisputeOutcome = "none" | "refund_buyer" | "pay_seller" | "policy";

export type DisputeDto = {
  id: string;
  disputeId: string;
  disputeType: "marketplace_order" | "housing_reservation" | "unknown";
  relatedId: string;
  buyer: string;
  seller: string;
  amount: string;
  status: DisputeStatus;
  outcome: DisputeOutcome;
  jurors: string | null;
  juryDeadline: string | null;
  refundVotes: number;
  payoutVotes: number;
};

export type DisputesResponse = {
  communityId: number;
  summary: { open: number; resolved: number; cancelled: number; refunded: number; paid: number; awaitingRuling?: number; policy?: number };
  disputes: DisputeDto[];
};

/** CommerceDisputes.DisputeOutcome: 1 REFUND_BUYER, 2 PAY_SELLER. */
export function parseOutcome(value: string): 1 | 2 | null {
  if (value === "refund_buyer") return 1;
  if (value === "pay_seller") return 2;
  return null;
}

export type DisputeAction = "requestJury" | "drawJury" | "castVote";

/** Permissionless jury steps; finalize/cancel are AccessManager-gated and live in the admin forms. */
export function disputeActions(input: { status: DisputeStatus; hasJurors: boolean; isJuror: boolean; juryDeadline: number | null; now: number }): DisputeAction[] {
  if (input.status !== "open") return [];
  if (!input.hasJurors) return ["requestJury", "drawJury"];
  if (input.isJuror && (input.juryDeadline === null || input.now <= input.juryDeadline)) return ["castVote"];
  return [];
}
