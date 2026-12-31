import { describe, expect, it } from "vitest";

import { describeProposeFailure } from "../../../../lib/valuable-actions/propose-failure";
import { getEngagementsUiI18n } from "../../../../lib/i18n-engagements-ui";

const t = getEngagementsUiI18n().valuableActions.admin;
const fallback = () => "fallback";

describe("describeProposeFailure", () => {
  it("maps a NotAuthorized revert (decoded) to the member credential hint", () => {
    const err = { cause: { data: { errorName: "NotAuthorized" } } };
    expect(describeProposeFailure(err, t, fallback)).toBe(t.notMember);
  });

  it("maps a NotAuthorized revert (message only) to the member credential hint", () => {
    const err = new Error('The contract function "proposeValuableAction" reverted with: NotAuthorized(0xabc)');
    expect(describeProposeFailure(err, t, fallback)).toBe(t.notMember);
  });

  it("says the member credential is needed, not governance tokens", () => {
    expect(t.notMember).toMatch(/credential/i);
    expect(t.notMember).toMatch(/governance tokens/i);
  });

  it("maps the pending cap revert", () => {
    expect(describeProposeFailure(new Error("Pending cap reached"), t, fallback)).toBe(t.capReached);
  });

  it("falls back for unknown errors", () => {
    expect(describeProposeFailure(new Error("boom"), t, fallback)).toBe("fallback");
  });
});
