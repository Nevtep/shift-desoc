import { describe, expect, it } from "vitest";

import {
  appealDetailPath,
  evaluateAppealPhase,
  classifyAppealActionError,
  closeWithoutPanelState,
  mergeAppealPanel,
  parseAppealDetail,
  type ChainAppeal
} from "../../../../lib/engagements/appeal-panel";
import { parseChainAppeal } from "../../../../lib/engagements/chain-state";

const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
const NOW = 1_800_000_000_000;

const chainAppeal = (over: Partial<ChainAppeal> = {}): ChainAppeal => ({
  engagementId: 5,
  appellant: "0x00000000000000000000000000000000000000cc",
  status: "PENDING",
  createdAt: new Date(NOW - 10_000),
  deadline: new Date(0),
  jurors: [],
  approvals: 0,
  rejections: 0,
  resolved: false,
  ...over
});

describe("parseChainAppeal", () => {
  it("reads getAppeal", () => {
    expect(parseChainAppeal([5n, A, "why", 2, 1000n, 2000n, [A, B], 1, 0, false])).toEqual({
      engagementId: 5,
      appellant: A,
      status: "REJECTED",
      createdAt: new Date(1_000_000),
      deadline: new Date(2_000_000),
      jurors: [A, B],
      approvals: 1,
      rejections: 0,
      resolved: false
    });
  });
  it("is null for malformed reads", () => {
    expect(parseChainAppeal(undefined)).toBeNull();
  });
});

describe("evaluateAppealPhase", () => {
  it("is loading while the chain read is missing and the indexer says pending", () => {
    expect(evaluateAppealPhase({ indexedStatus: "PENDING", chain: null, nowMs: NOW })).toEqual({ phase: "loading" });
  });
  it("waits for its panel when no jurors exist, even long after it was filed", () => {
    expect(evaluateAppealPhase({ indexedStatus: "PENDING", chain: chainAppeal(), nowMs: NOW })).toEqual({ phase: "no-panel" });
    expect(evaluateAppealPhase({ indexedStatus: "PENDING", chain: chainAppeal({ createdAt: new Date(0) }), nowMs: NOW })).toEqual({ phase: "no-panel" });
  });
  it("is voting before the chain deadline and expired after it, using only the chain deadline", () => {
    const base = { jurors: [A], deadline: new Date(NOW + 5_000) };
    expect(evaluateAppealPhase({ indexedStatus: "PENDING", chain: chainAppeal(base), nowMs: NOW }).phase).toBe("voting");
    expect(
      evaluateAppealPhase({ indexedStatus: "PENDING", chain: chainAppeal({ ...base, deadline: new Date(NOW - 1) }), nowMs: NOW }).phase
    ).toBe("expired");
  });
  it("is resolved when the chain or the indexer says so, with the outcome", () => {
    expect(
      evaluateAppealPhase({ indexedStatus: "PENDING", chain: chainAppeal({ resolved: true, status: "APPROVED", jurors: [A] }), nowMs: NOW })
    ).toEqual({ phase: "resolved", outcome: "APPROVED" });
    expect(evaluateAppealPhase({ indexedStatus: "REJECTED", chain: null, nowMs: NOW })).toEqual({
      phase: "resolved",
      outcome: "REJECTED"
    });
  });
});

describe("closeWithoutPanelState", () => {
  it("opens one second after createdAt + 7 days, like the contract", () => {
    const createdAt = new Date(NOW);
    const limit = NOW + 7 * 86_400_000;
    expect(closeWithoutPanelState(createdAt, limit)).toEqual({ closable: false, from: new Date(limit + 1000) });
    expect(closeWithoutPanelState(createdAt, limit + 1000).closable).toBe(true);
  });
});

describe("parseAppealDetail / mergeAppealPanel", () => {
  it("reads jurors from the documented endpoint and treats missing fields as absent", () => {
    const parsed = parseAppealDetail({
      appealId: 3,
      status: "PENDING",
      panelDrawnAt: null,
      jurors: [{ juror: A.toUpperCase().replace("0X", "0x"), decision: "APPROVE", decidedAt: "2026-01-01T00:00:00Z" }, { juror: B }]
    });
    expect(parsed?.jurors).toEqual([
      { juror: A, decision: "APPROVE", decidedAt: "2026-01-01T00:00:00Z" },
      { juror: B, decision: null, decidedAt: null }
    ]);
    expect(parsed?.approvalsCount).toBeNull();
    expect(parsed?.juryRequest).toBeNull();
    expect(parseAppealDetail(null)).toBeNull();
    expect(parseAppealDetail({ appealId: 3 })?.jurors).toEqual([]);
  });
  it("reads where the random number of the panel is", () => {
    const juryRequest = { engagementsAddress: A, randomness: B, requestId: "12", status: "NUMBER_RECEIVED" };
    expect(parseAppealDetail({ appealId: 3, juryRequest })?.juryRequest).toEqual({ engagements: A, randomness: B, requestId: 12n, status: "NUMBER_RECEIVED" });
  });
  it("accepts appealJurors as the key used by the engagement endpoint", () => {
    expect(parseAppealDetail({ appealId: 3, appealJurors: [{ juror: A, decision: "REJECT" }] })?.jurors[0]).toMatchObject({ juror: A, decision: "REJECT" });
  });
  it("lists chain jurors as authoritative and overlays indexed decisions (unknown when the indexer lacks it)", () => {
    expect(mergeAppealPanel([A, B], [{ juror: A, decision: "APPROVE", decidedAt: null }])).toEqual([
      { juror: A, decision: "APPROVE", decidedAt: null },
      { juror: B, decision: null, decidedAt: null }
    ]);
  });
  it("falls back to indexed jurors when the chain list is not available", () => {
    expect(mergeAppealPanel(null, [{ juror: B, decision: "NO_VOTE", decidedAt: null }])).toEqual([{ juror: B, decision: "NO_VOTE", decidedAt: null }]);
  });
});

describe("appealDetailPath", () => {
  it("targets the documented endpoint", () => {
    expect(appealDetailPath(84532, 3)).toBe("/communities/84532/appeals/3");
  });
});

describe("classifyAppealActionError", () => {
  it.each([
    ["NotAuthorized(0x1)", "not-assigned"],
    ["execution reverted: Juror already voted", "already-voted"],
    ["execution reverted: Appeal deadline passed", "deadline-passed"],
    ["execution reverted: Appeal deadline not reached", "deadline-not-reached"],
    ["execution reverted: Appeal panel not drawn", "no-panel"],
    ["execution reverted: Appeal already resolved", "already-resolved"]
  ])("maps %s to %s", (raw, kind) => {
    expect(classifyAppealActionError(new Error(raw)).kind).toBe(kind);
  });
  it("detects a wallet cancellation and keeps unknown reverts readable", () => {
    expect(classifyAppealActionError({ shortMessage: "User rejected the request." }).kind).toBe("cancelled");
    expect(classifyAppealActionError(new Error("execution reverted: weird"))).toEqual({ kind: "other", message: "weird" });
  });
});
