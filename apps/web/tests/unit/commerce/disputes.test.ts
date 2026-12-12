import { describe, expect, it } from "vitest";

import { disputeActions, parseOutcome } from "../../../lib/commerce/disputes";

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
});
