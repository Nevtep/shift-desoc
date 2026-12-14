import { describe, expect, it } from "vitest";

import { disputeOutcomeLabel, disputeTypeLabel, summarizeDisputes, type DisputeRow } from "../../src/commerce/disputes";

const row = (status: DisputeRow["status"], outcome: DisputeRow["outcome"] = "none"): DisputeRow => ({ status, outcome });

describe("commerce disputes helpers", () => {
  it("labels enum values from the contract", () => {
    expect(disputeTypeLabel(0)).toBe("marketplace_order");
    expect(disputeTypeLabel(1)).toBe("housing_reservation");
    expect(disputeOutcomeLabel(1)).toBe("refund_buyer");
    expect(disputeOutcomeLabel(2)).toBe("pay_seller");
    expect(disputeOutcomeLabel(0)).toBe("none");
  });

  it("counts disputes by status and resolved outcome", () => {
    const s = summarizeDisputes([row("open"), row("resolved", "refund_buyer"), row("resolved", "pay_seller"), row("resolved", "refund_buyer"), row("cancelled")]);
    expect(s).toEqual({ open: 1, awaitingRuling: 0, resolved: 3, cancelled: 1, refunded: 2, paid: 1, policy: 0 });
  });
});
