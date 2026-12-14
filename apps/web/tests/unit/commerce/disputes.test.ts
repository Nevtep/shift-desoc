import { describe, expect, it } from "vitest";

import { disputeActions, parseOutcome, type DisputeOutcome, type DisputeStatus } from "../../../lib/commerce/disputes";
import { getDisputesI18n } from "../../../lib/i18n-commerce-disputes";

describe("commerce dispute helpers", () => {
  it("maps outcome names to the contract enum", () => {
    expect(parseOutcome("refund_buyer")).toBe(1);
    expect(parseOutcome("pay_seller")).toBe(2);
    expect(parseOutcome("none")).toBeNull();
  });

  it("offers jury steps by dispute state", () => {
    expect(disputeActions({ status: "open", hasJurors: false, isJuror: false, juryDeadline: null, now: 10 })).toEqual(["requestJury", "drawJury"]);
    expect(disputeActions({ status: "open", hasJurors: true, isJuror: true, juryDeadline: 100, now: 10 })).toEqual(["castVote"]);
    expect(disputeActions({ status: "open", hasJurors: true, isJuror: false, juryDeadline: 100, now: 10 })).toEqual([]);
    expect(disputeActions({ status: "resolved", hasJurors: true, isJuror: true, juryDeadline: 100, now: 10 })).toEqual([]);
  });

  it("the arbitrator hand-off offers no jury steps and parseOutcome ignores the policy outcome", () => {
    expect(disputeActions({ status: "awaiting_ruling", hasJurors: false, isJuror: false, juryDeadline: null, now: 10 })).toEqual([]);
    expect(parseOutcome("policy")).toBeNull();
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
