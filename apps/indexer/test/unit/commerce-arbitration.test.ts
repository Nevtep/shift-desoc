import { describe, expect, it } from "vitest";

import {
  buildEvidenceId,
  disputeOutcomeLabel,
  summarizeDisputes,
  type DisputeRow,
} from "../../src/commerce/disputes";
import { nextOrderStatusAfterDispute } from "../../src/commerce/marketplace";

const row = (status: DisputeRow["status"], outcome: DisputeRow["outcome"] = "none"): DisputeRow => ({ status, outcome });

describe("arbitration states (SHI-320 S6/S7)", () => {
  it("labels the POLICY outcome (arbitrator refused to rule)", () => {
    expect(disputeOutcomeLabel(3)).toBe("policy");
  });

  it("counts awaiting_ruling and policy outcomes", () => {
    const s = summarizeDisputes([row("open"), row("awaiting_ruling"), row("resolved", "policy"), row("resolved", "refund_buyer")]);
    expect(s).toEqual({ open: 1, awaitingRuling: 1, resolved: 2, cancelled: 0, refunded: 1, paid: 0, policy: 1 });
  });

  it("builds a stable evidence id per log", () => {
    expect(buildEvidenceId("0xAB", 3)).toBe("0xab:3");
  });
});

describe("order state around disputes (SHI-320 S5)", () => {
  it("returns a cancelled dispute's order to fulfilled", () => {
    expect(nextOrderStatusAfterDispute("disputed", "cancelled")).toBe("fulfilled");
  });

  it("does not touch an order that already left disputed (settle/refund events win)", () => {
    expect(nextOrderStatusAfterDispute("settled", "resolved")).toBe("settled");
    expect(nextOrderStatusAfterDispute("refunded", "resolved")).toBe("refunded");
    expect(nextOrderStatusAfterDispute("cancelled", "resolved")).toBe("cancelled");
  });

  it("keeps disputed when the resolution event arrives first and no other event follows", () => {
    expect(nextOrderStatusAfterDispute("disputed", "resolved")).toBe("disputed");
  });
});
