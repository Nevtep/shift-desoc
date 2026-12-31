import { describe, expect, it } from "vitest";

import type { ChainEngagement } from "../../../../lib/engagements/chain-state";
import { evaluateVoteEligibility } from "../../../../lib/engagements/vote-eligibility";

const JUROR = "0x00000000000000000000000000000000000000a1";
const PART = "0x00000000000000000000000000000000000000b2";
const NOW = 1_000_000;

const chain = (over: Partial<ChainEngagement> = {}): ChainEngagement => ({
  valuableActionId: 1,
  participant: PART,
  evidenceCid: "cid",
  status: "PENDING",
  createdAt: new Date(0),
  verifyDeadline: new Date(NOW + 10_000),
  jurors: [JUROR],
  approvals: 0,
  rejections: 0,
  resolved: false,
  ...over
});

const check = (over: Partial<Parameters<typeof evaluateVoteEligibility>[0]> = {}) =>
  evaluateVoteEligibility({ account: JUROR, chain: chain(), hasVoted: false, nowMs: NOW, ...over });

describe("evaluateVoteEligibility mirrors Engagements.verify", () => {
  it("allows an assigned juror who has not voted", () => {
    expect(check()).toEqual({ ok: true });
    expect(check({ account: JUROR.toUpperCase().replace("0X", "0x") })).toEqual({ ok: true });
  });

  it("blocks each state with its own reason", () => {
    expect(check({ account: undefined })).toEqual({ ok: false, reason: "disconnected" });
    expect(check({ account: PART, chain: chain({ jurors: [PART, JUROR] }) })).toEqual({ ok: false, reason: "participant" });
    expect(check({ account: "0x00000000000000000000000000000000000000c3" })).toEqual({ ok: false, reason: "not-juror" });
    expect(check({ hasVoted: true })).toEqual({ ok: false, reason: "already-voted" });
    expect(check({ chain: chain({ status: "REJECTED", resolved: true }) })).toEqual({ ok: false, reason: "not-pending" });
    expect(check({ nowMs: NOW + 20_000 })).toEqual({ ok: false, reason: "deadline-passed" });
  });

  it("never claims eligibility when the chain reads are missing", () => {
    expect(check({ chain: null })).toEqual({ ok: false, reason: "unknown" });
    expect(check({ hasVoted: undefined })).toEqual({ ok: false, reason: "unknown" });
  });
});
