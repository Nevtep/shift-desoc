import { encodeAbiParameters, encodeEventTopics } from "viem";
import { describe, expect, it } from "vitest";

import abiJson from "../../../../abis/Engagements.json";
import {
  blocksUntilSeed,
  classifyDrawReceipt,
  evaluateDrawReadiness,
  formatDrawJuryError
} from "../../../../lib/engagements/draw-jury";

const ENGAGEMENTS = "0x0000000000000000000000000000000000000008" as const;
const J1 = "0x00000000000000000000000000000000000000a1" as const;

function jurorsAssignedLog(engagementId: bigint) {
  return {
    address: ENGAGEMENTS,
    topics: encodeEventTopics({ abi: abiJson.abi, eventName: "JurorsAssigned", args: { engagementId } }),
    data: encodeAbiParameters([{ type: "address[]", name: "jurors" }], [[J1]])
  };
}
function seedCommittedLog(engagementId: bigint, seedBlock: bigint) {
  return {
    address: ENGAGEMENTS,
    topics: encodeEventTopics({ abi: abiJson.abi, eventName: "JurySeedCommitted", args: { engagementId } }),
    data: encodeAbiParameters([{ type: "uint64", name: "seedBlock" }], [seedBlock])
  };
}

describe("blocksUntilSeed", () => {
  it("is seed - current + 1 while block.number <= seedBlock (contract needs block.number > seedBlock)", () => {
    expect(blocksUntilSeed(100n, 98n)).toBe(3);
    expect(blocksUntilSeed(100n, 100n)).toBe(1);
  });
  it("is 0 once the current block is past the seed block", () => {
    expect(blocksUntilSeed(100n, 101n)).toBe(0);
    expect(blocksUntilSeed(100n, 500n)).toBe(0);
  });
});

describe("evaluateDrawReadiness", () => {
  it("is unknown (never ready) while the seed block or the current block is not read", () => {
    expect(evaluateDrawReadiness({ seedBlock: null, currentBlock: 10n })).toEqual({ state: "unknown" });
    expect(evaluateDrawReadiness({ seedBlock: 10n, currentBlock: null })).toEqual({ state: "unknown" });
  });
  it("waits with the number of blocks left, then is ready", () => {
    expect(evaluateDrawReadiness({ seedBlock: 12n, currentBlock: 11n })).toEqual({ state: "waiting", blocksLeft: 2 });
    expect(evaluateDrawReadiness({ seedBlock: 12n, currentBlock: 13n })).toEqual({ state: "ready" });
  });
});

describe("classifyDrawReceipt", () => {
  it("reports drawn when JurorsAssigned for this engagement is in the receipt", () => {
    expect(classifyDrawReceipt([jurorsAssignedLog(7n)], 7)).toEqual({ kind: "drawn" });
  });
  it("reports rearmed with the new seed block when only JurySeedCommitted is present", () => {
    expect(classifyDrawReceipt([seedCommittedLog(7n, 900n)], 7)).toEqual({ kind: "rearmed", seedBlock: 900n });
  });
  it("ignores events of other engagements and unrelated logs", () => {
    expect(classifyDrawReceipt([jurorsAssignedLog(8n), { address: ENGAGEMENTS, topics: ["0x01"], data: "0x" }], 7)).toEqual({ kind: "unknown" });
  });
});

describe("formatDrawJuryError", () => {
  it("explains a seed that is not reached yet", () => {
    expect(formatDrawJuryError({ shortMessage: "execution reverted: Seed block not reached" })).toEqual({
      kind: "seed-not-reached",
      message: expect.stringMatching(/seed block has not been reached/i)
    });
  });
  it("maps Insufficient jurors selected to the add-verifiers reason", () => {
    expect(formatDrawJuryError(new Error("execution reverted: Insufficient jurors selected"))).toEqual({
      kind: "insufficient-jurors",
      message: expect.stringMatching(/not enough eligible verifiers: add verifiers first/i)
    });
  });
  it("maps already assigned, not pending and wallet rejection", () => {
    expect(formatDrawJuryError(new Error("Jurors already assigned")).message).toMatch(/already been drawn/i);
    expect(formatDrawJuryError(new Error("Engagement not pending")).message).toMatch(/no longer pending/i);
    expect(formatDrawJuryError({ shortMessage: "User rejected the request." })).toMatchObject({ kind: "cancelled" });
  });
  it("falls back to the stripped revert message", () => {
    expect(formatDrawJuryError(new Error("execution reverted: weird")).message).toBe("weird");
  });
});
