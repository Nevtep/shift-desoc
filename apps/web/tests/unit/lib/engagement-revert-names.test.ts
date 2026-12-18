import { describe, expect, it } from "vitest";

import { formatAppealError } from "../../../lib/engagements/appeal";
import { classifyAppealActionError } from "../../../lib/engagements/appeal-panel";
import { formatDrawJuryError } from "../../../lib/engagements/draw-jury";
import { formatResolveExpiredError } from "../../../lib/engagements/resolve-expired";

/** viem puts the decoded custom error in `message`; `shortMessage` only names the function. */
const revert = (name: string) =>
  Object.assign(new Error(`The contract function "f" reverted.\n\nError: ${name}()`), {
    shortMessage: 'The contract function "f" reverted.',
  });

describe("custom error reverts from Engagements", () => {
  it.each([
    ["SeedBlockNotReached", "seed-not-reached"],
    ["InsufficientJurors", "insufficient-jurors"],
    ["InsufficientVerifiers", "insufficient-jurors"],
    ["JurorsAlreadyAssigned", "already-drawn"],
    ["EngagementNotPending", "not-pending"],
  ])("draws: %s is %s", (name, kind) => {
    expect(formatDrawJuryError(revert(name)).kind).toBe(kind);
  });

  it.each([
    ["JurorAlreadyVoted", "already-voted"],
    ["AppealDeadlineNotReached", "deadline-not-reached"],
    ["AppealDeadlinePassed", "deadline-passed"],
    ["AppealPanelNotDrawn", "not-drawn"],
    ["AppealAlreadyResolved", "already-resolved"],
    ["AppealNotFound", "invalid-appeal"],
    ["InsufficientJurors", "insufficient-jurors"],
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

describe("custom error reverts from appealing", () => {
  it.each([
    ["NotAuthorized", /Only the participant/],
    ["NotRejected", /Only a rejected engagement/],
    ["EmptyAppealReason", /needs a reason/],
    ["AlreadyAppealed", /cannot be appealed/],
    ["AppealWindowClosed", /cannot be appealed/],
  ])("%s is explained", (name, text) => {
    expect(formatAppealError(revert(name))).toMatch(text);
  });
});
