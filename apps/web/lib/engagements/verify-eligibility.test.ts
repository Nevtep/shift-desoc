import { describe, expect, it } from "vitest";

import { evaluateVerifyEligibility } from "./verify-eligibility";
import type { ChainEngagement } from "./chain-state";

const WALLET = "0x" + "1".repeat(40);
const OTHER = "0x" + "2".repeat(40);
const NOW = Date.parse("2026-06-01T00:00:00Z");

const chain = (patch: Partial<ChainEngagement> = {}): ChainEngagement => ({
  valuableActionId: 1,
  participant: OTHER,
  evidenceCid: "bafy",
  status: "PENDING",
  createdAt: new Date(NOW - 3_600_000),
  verifyDeadline: new Date(NOW + 3_600_000),
  jurors: [WALLET, "0x" + "3".repeat(40)],
  approvals: 0,
  rejections: 0,
  resolved: false,
  ...patch
});

const base = { connected: true, wallet: WALLET, chain: chain(), chainFailed: false, hasVoted: false as boolean | null, nowMs: NOW };

describe("evaluateVerifyEligibility", () => {
  it("allows an assigned juror who has not voted on a pending engagement", () => {
    expect(evaluateVerifyEligibility(base)).toEqual({ allowed: true, reason: null });
  });

  it("blocks a disconnected wallet", () => {
    expect(evaluateVerifyEligibility({ ...base, connected: false, wallet: undefined })).toMatchObject({ allowed: false, reason: "not_connected" });
  });

  it("says the check could not be done when the chain read failed or is missing, never claiming allowed", () => {
    expect(evaluateVerifyEligibility({ ...base, chain: null, chainFailed: true })).toMatchObject({ allowed: false, reason: "check_failed" });
    expect(evaluateVerifyEligibility({ ...base, chain: null })).toMatchObject({ allowed: false, reason: "checking" });
  });

  it("blocks the engagement participant (also when listed on the panel)", () => {
    expect(
      evaluateVerifyEligibility({ ...base, chain: chain({ participant: WALLET.toUpperCase().replace("0X", "0x") }) })
    ).toMatchObject({ allowed: false, reason: "is_participant" });
  });

  it("blocks a wallet that is not on the juror panel", () => {
    expect(evaluateVerifyEligibility({ ...base, chain: chain({ jurors: [OTHER] }) })).toMatchObject({ allowed: false, reason: "not_juror" });
  });

  it("blocks resolved or non-pending engagements", () => {
    expect(evaluateVerifyEligibility({ ...base, chain: chain({ resolved: true, status: "APPROVED" }) })).toMatchObject({ allowed: false, reason: "not_pending" });
    expect(evaluateVerifyEligibility({ ...base, chain: chain({ status: "REVOKED" }) })).toMatchObject({ allowed: false, reason: "not_pending" });
  });

  it("blocks after the verification deadline", () => {
    expect(evaluateVerifyEligibility({ ...base, chain: chain({ verifyDeadline: new Date(NOW - 1) }) })).toMatchObject({ allowed: false, reason: "deadline_passed" });
  });

  it("blocks a juror that already voted, and reports checking while the vote read is pending", () => {
    expect(evaluateVerifyEligibility({ ...base, hasVoted: true })).toMatchObject({ allowed: false, reason: "already_voted" });
    expect(evaluateVerifyEligibility({ ...base, hasVoted: null })).toMatchObject({ allowed: false, reason: "checking" });
    expect(evaluateVerifyEligibility({ ...base, hasVoted: null, voteReadFailed: true })).toMatchObject({ allowed: false, reason: "check_failed" });
  });

  it("follows the contract guard order: participant before panel membership", () => {
    expect(
      evaluateVerifyEligibility({ ...base, chain: chain({ participant: WALLET, jurors: [OTHER] }) })
    ).toMatchObject({ reason: "is_participant" });
  });
});
