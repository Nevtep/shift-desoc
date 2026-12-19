import { describe, expect, it } from "vitest";

import { canSubmitEvidence, parseOutcome, type DisputeOutcome, type DisputeStatus } from "../../../lib/commerce/disputes";
import { getDisputesI18n } from "../../../lib/i18n-commerce-disputes";

describe("commerce dispute helpers", () => {
  it("maps outcome names to the contract enum", () => {
    expect(parseOutcome("refund_buyer")).toBe(1);
    expect(parseOutcome("pay_seller")).toBe(2);
    expect(parseOutcome("none")).toBeNull();
  });

  it("only the buyer or seller can submit evidence, while the dispute is open or awaiting the ruling", () => {
    const base = { buyer: "0xb", seller: "0xs" };
    expect(canSubmitEvidence({ ...base, status: "open", account: "0xB" })).toBe(true);
    expect(canSubmitEvidence({ ...base, status: "awaiting_ruling", account: "0xs" })).toBe(true);
    expect(canSubmitEvidence({ ...base, status: "awaiting_ruling", account: "0xother" })).toBe(false);
    expect(canSubmitEvidence({ ...base, status: "resolved", account: "0xb" })).toBe(false);
    expect(canSubmitEvidence({ ...base, status: "open", account: undefined })).toBe(false);
  });

  it("parseOutcome ignores the policy outcome", () => {
    expect(parseOutcome("policy")).toBeNull();
  });

  it("has no jury/vote copy: the merged contract has no juror flow", () => {
    for (const locale of ["en", "es"] as const) {
      const t = getDisputesI18n(locale) as Record<string, unknown>;
      for (const k of ["votes", "jurors", "requestJury", "drawJury", "voteRefund", "votePay"]) expect(t[k]).toBeUndefined();
      expect(t.submitEvidence).toBeTruthy();
      expect(t.evidenceURI).toBeTruthy();
      expect(t.awaitingNote).toBeTruthy();
    }
  });

  it("labels every status and outcome the indexer can return, in EN and ES", () => {
    const statuses: DisputeStatus[] = ["open", "awaiting_ruling", "resolved", "cancelled"];
    const outcomes: DisputeOutcome[] = ["none", "refund_buyer", "pay_seller", "policy"];
    for (const locale of ["en", "es"] as const) {
      const t = getDisputesI18n(locale);
      for (const st of statuses) expect(t.status[st]).toBeTruthy();
      for (const o of outcomes) expect(t.outcome[o]).toBeTruthy();
      expect(t.awaitingRuling).toBeTruthy();
      expect(t.policy).toBeTruthy();
    }
  });
});
