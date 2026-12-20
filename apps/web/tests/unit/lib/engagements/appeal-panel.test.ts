import { encodeAbiParameters, encodeEventTopics } from "viem";
import { describe, expect, it } from "vitest";

import abiJson from "../../../../abis/Engagements.json";

import {
  appealDetailPath,
  evaluateAppealPhase,
  classifyAppealActionError,
  closeWithoutPanelState,
  didDrawAppealPanel,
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
  seedBlock: 100n,
  ...over
});

describe("parseChainAppeal", () => {
  it("joins getAppeal (deadline, jurors) with the public appeals getter (seedBlock)", () => {
    const getAppealRaw = [5n, A, "why", 2, 1000n, 2000n, [A, B], 1, 0, false];
    const appealsRaw = [5n, A, "why", 1000n, 2, 1, 0, false, 321n, 2000n];
    expect(parseChainAppeal(getAppealRaw, appealsRaw)).toEqual({
      engagementId: 5,
      appellant: A,
      status: "REJECTED",
      createdAt: new Date(1_000_000),
      deadline: new Date(2_000_000),
      jurors: [A, B],
      approvals: 1,
      rejections: 0,
      resolved: false,
      seedBlock: 321n
    });
  });
  it("is null for malformed reads and keeps seedBlock null when the getter is unavailable", () => {
    expect(parseChainAppeal(undefined, undefined)).toBeNull();
    expect(parseChainAppeal([5n, A, "why", 0, 1000n, 0n, [], 0, 0, false], undefined)?.seedBlock).toBeNull();
  });
});

describe("evaluateAppealPhase", () => {
  it("is loading while the chain read is missing and the indexer says pending", () => {
    expect(evaluateAppealPhase({ indexedStatus: "PENDING", chain: null, nowMs: NOW, currentBlock: 1n })).toEqual({ phase: "loading" });
  });
  it("needs a draw when no jurors exist, waiting for the seed with blocks left", () => {
    expect(evaluateAppealPhase({ indexedStatus: "PENDING", chain: chainAppeal(), nowMs: NOW, currentBlock: 99n })).toEqual({
      phase: "needs-draw",
      readiness: { state: "waiting", blocksLeft: 2 }
    });
    expect(evaluateAppealPhase({ indexedStatus: "PENDING", chain: chainAppeal(), nowMs: NOW, currentBlock: 101n })).toEqual({
      phase: "needs-draw",
      readiness: { state: "ready" }
    });
  });
  it("is unknown readiness when the seed block could not be read", () => {
    expect(
      evaluateAppealPhase({ indexedStatus: "PENDING", chain: chainAppeal({ seedBlock: null }), nowMs: NOW, currentBlock: 101n })
    ).toEqual({ phase: "needs-draw", readiness: { state: "unknown" } });
  });
  it("is voting before the chain deadline and expired after it, using only the chain deadline", () => {
    const base = { jurors: [A], deadline: new Date(NOW + 5_000) };
    expect(evaluateAppealPhase({ indexedStatus: "PENDING", chain: chainAppeal(base), nowMs: NOW, currentBlock: 1n }).phase).toBe("voting");
    expect(
      evaluateAppealPhase({ indexedStatus: "PENDING", chain: chainAppeal({ ...base, deadline: new Date(NOW - 1) }), nowMs: NOW, currentBlock: 1n }).phase
    ).toBe("expired");
  });
  it("is resolved when the chain or the indexer says so, with the outcome", () => {
    expect(
      evaluateAppealPhase({ indexedStatus: "PENDING", chain: chainAppeal({ resolved: true, status: "APPROVED", jurors: [A] }), nowMs: NOW, currentBlock: 1n })
    ).toEqual({ phase: "resolved", outcome: "APPROVED" });
    expect(evaluateAppealPhase({ indexedStatus: "REJECTED", chain: null, nowMs: NOW, currentBlock: null })).toEqual({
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
    expect(parseAppealDetail(null)).toBeNull();
    expect(parseAppealDetail({ appealId: 3 })?.jurors).toEqual([]);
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
    ["execution reverted: Appeal panel not drawn", "not-drawn"],
    ["execution reverted: Appeal already resolved", "already-resolved"],
    ["execution reverted: Seed block not reached", "seed-not-reached"],
    ["execution reverted: Insufficient jurors selected", "insufficient-jurors"],
    ["execution reverted: Jurors already assigned", "already-drawn"]
  ])("maps %s to %s", (raw, kind) => {
    expect(classifyAppealActionError(new Error(raw)).kind).toBe(kind);
  });
  it("detects a wallet cancellation and keeps unknown reverts readable", () => {
    expect(classifyAppealActionError({ shortMessage: "User rejected the request." }).kind).toBe("cancelled");
    expect(classifyAppealActionError(new Error("execution reverted: weird"))).toEqual({ kind: "other", message: "weird" });
  });
});

describe("didDrawAppealPanel", () => {
  const log = (appealId: bigint) => ({
    address: "0x0000000000000000000000000000000000000008",
    topics: encodeEventTopics({ abi: abiJson.abi, eventName: "AppealJurorsAssigned", args: { appealId, engagementId: 50n } }),
    data: encodeAbiParameters([{ type: "address[]", name: "jurors" }], [[A]])
  });
  it("is true only for an AppealJurorsAssigned of this appeal", () => {
    expect(didDrawAppealPanel([log(3n)], 3)).toBe(true);
    expect(didDrawAppealPanel([log(4n)], 3)).toBe(false);
    expect(didDrawAppealPanel([], 3)).toBe(false);
  });
});
