import { describe, expect, it } from "vitest";
import { encodeFunctionData } from "viem";

import {
  ELECTION_ACTION_CONFIG,
  ELECTION_ADMIN_CONFIG,
  buildElectionActionCall,
  describeElectionCall,
  explainElectionRevert,
  type ElectionDto
} from "./election-actions";

const C = "0x" + "a".repeat(40);

describe("buildElectionActionCall", () => {
  it("builds createElection with windows in seconds and encodes against the ABI", () => {
    const call = buildElectionActionCall({ kind: "create", seats: 3, applyHours: 24, voteHours: 48, termDays: 90, metadataCid: " bafyRules " });
    expect(call).toEqual({ functionName: "createElection", args: [3, 86_400n, 172_800n, 7_776_000n, "bafyRules"] });
    expect(() => encodeFunctionData({ abi: ELECTION_ADMIN_CONFIG.abi, functionName: call.functionName, args: call.args } as never)).not.toThrow();
  });

  it("rejects invalid election parameters", () => {
    const base = { kind: "create", seats: 3, applyHours: 24, voteHours: 48, termDays: 90, metadataCid: "c" } as const;
    expect(() => buildElectionActionCall({ ...base, seats: 0 })).toThrow(/seats/i);
    expect(() => buildElectionActionCall({ ...base, seats: 256 })).toThrow(/seats/i);
    expect(() => buildElectionActionCall({ ...base, applyHours: 0 })).toThrow(/window/i);
    expect(() => buildElectionActionCall({ ...base, voteHours: -1 })).toThrow(/window/i);
    expect(() => buildElectionActionCall({ ...base, termDays: 0 })).toThrow(/term/i);
    expect(() => buildElectionActionCall({ ...base, metadataCid: " " })).toThrow(/rules/i);
  });

  it("builds applyAsCandidate, vote and finalize", () => {
    expect(buildElectionActionCall({ kind: "apply", electionId: "2", platformCid: " bafyP " })).toEqual({ functionName: "applyAsCandidate", args: [2n, "bafyP"] });
    expect(buildElectionActionCall({ kind: "vote", electionId: "2", candidate: C })).toEqual({ functionName: "vote", args: [2n, C] });
    expect(buildElectionActionCall({ kind: "finalize", electionId: "2" })).toEqual({ functionName: "finalize", args: [2n] });
    for (const call of [
      buildElectionActionCall({ kind: "apply", electionId: "2", platformCid: "p" }),
      buildElectionActionCall({ kind: "vote", electionId: "2", candidate: C }),
      buildElectionActionCall({ kind: "finalize", electionId: "2" })
    ]) {
      expect(() => encodeFunctionData({ abi: ELECTION_ACTION_CONFIG.abi, functionName: call.functionName, args: call.args } as never)).not.toThrow();
    }
  });

  it("requires a platform CID, a valid candidate and a numeric election id", () => {
    expect(() => buildElectionActionCall({ kind: "apply", electionId: "2", platformCid: " " })).toThrow(/platform/i);
    expect(() => buildElectionActionCall({ kind: "vote", electionId: "2", candidate: "nope" })).toThrow(/candidate/i);
    expect(() => buildElectionActionCall({ kind: "finalize", electionId: "x" })).toThrow(/election/i);
  });
});

describe("describe and explain", () => {
  it("summarises the proposal call", () => {
    const call = buildElectionActionCall({ kind: "create", seats: 3, applyHours: 24, voteHours: 48, termDays: 90, metadataCid: "bafyRules" });
    expect(describeElectionCall(call)).toBe("Open a verifier election: 3 seats, 24h to apply, 48h to vote, 90 day term. Rules: bafyRules.");
  });

  it("maps contract reverts to plain language", () => {
    expect(explainElectionRevert({ shortMessage: "execution reverted: Application window closed" })).toMatch(/application window/i);
    expect(explainElectionRevert({ shortMessage: "execution reverted: No voting power at snapshot" })).toMatch(/delegate/i);
    expect(explainElectionRevert({ shortMessage: "execution reverted: Already voted" })).toMatch(/already voted/i);
    expect(explainElectionRevert({ shortMessage: "execution reverted: Voting still open" })).toMatch(/still open/i);
    expect(explainElectionRevert({ shortMessage: "execution reverted: Below minimum membership votes" })).toMatch(/minimum/i);
    expect(explainElectionRevert({ shortMessage: "execution reverted: Seats above policy" })).toMatch(/policy/i);
    expect(explainElectionRevert({ shortMessage: "User rejected the request" })).toMatch(/cancelled/i);
  });

  it("exposes the ElectionDto shape used by the panel", () => {
    const e: ElectionDto = { electionId: "1", seats: 1, applyEnd: "1", voteEnd: "2", termDuration: "3", termEnd: null, snapshot: "4", metadataCid: "r", phase: "applying", winners: [], candidates: [], voterCount: 0 };
    expect(e.phase).toBe("applying");
  });
});
