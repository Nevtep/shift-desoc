import { describe, expect, it } from "vitest";

import { classifyAppealActionError } from "../../../lib/engagements/appeal-panel";
import { formatResolveExpiredError } from "../../../lib/engagements/resolve-expired";

/** viem puts the decoded custom error in `message`; `shortMessage` only names the function. */
const revert = (name: string) =>
  Object.assign(new Error(`The contract function "f" reverted.\n\nError: ${name}()`), {
    shortMessage: 'The contract function "f" reverted.',
  });

describe("custom error reverts from Engagements", () => {
  it.each([
    ["JurorAlreadyVoted", "already-voted"],
    ["AppealDeadlineNotReached", "deadline-not-reached"],
    ["AppealDeadlinePassed", "deadline-passed"],
    ["AppealPanelNotDrawn", "no-panel"],
    ["AppealAlreadyResolved", "already-resolved"],
    ["AppealNotFound", "invalid-appeal"],
  ])("appeals: %s is %s", (name, kind) => {
    expect(classifyAppealActionError(revert(name)).kind).toBe(kind);
  });

  it.each([
    ["VerificationDeadlineNotReached", /window has not ended/],
    ["EngagementNotPending", /no longer pending/],
    ["EngagementAlreadyResolved", /already resolved/],
  ])("expiry: %s is explained", (name, text) => {
    expect(formatResolveExpiredError(revert(name))).toMatch(text);
  });
});
