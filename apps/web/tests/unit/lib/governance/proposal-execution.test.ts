import { describe, expect, it } from "vitest";

import { parseProposalEnvelope, resolveExecutionAction } from "../../../../lib/governance/proposal-execution";

const T = "0x1111111111111111111111111111111111111111";
const HASH = `0x${"ab".repeat(32)}`;

describe("resolveExecutionAction (on-chain Governor state, never proposalNeedsQueuing)", () => {
  it("offers Queue for Succeeded (4)", () => {
    expect(resolveExecutionAction({ state: 4, eta: 0n, nowSec: 100n })).toEqual({ kind: "queue" });
  });

  it("waits while Queued (5) before the ETA and exposes the ETA", () => {
    expect(resolveExecutionAction({ state: 5, eta: 200n, nowSec: 100n })).toEqual({ kind: "wait", eta: 200n });
  });

  it("offers Execute once Queued and the ETA has passed", () => {
    expect(resolveExecutionAction({ state: 5, eta: 200n, nowSec: 200n })).toEqual({ kind: "execute" });
  });

  it("offers nothing for Executed (7), Canceled (2), Defeated (3), Expired (6) and Pending/Active", () => {
    for (const state of [0, 1, 2, 3, 6, 7]) {
      expect(resolveExecutionAction({ state, eta: 0n, nowSec: 100n })).toEqual({ kind: "none" });
    }
  });

  it("is unknown when the state could not be read", () => {
    expect(resolveExecutionAction({ state: undefined, eta: null, nowSec: 100n })).toEqual({ kind: "unknown" });
  });

  it("is unknown for a Queued proposal without an ETA", () => {
    expect(resolveExecutionAction({ state: 5, eta: null, nowSec: 100n })).toEqual({ kind: "unknown" });
  });
});

describe("parseProposalEnvelope fails closed", () => {
  const ok = { targets: [T], values: ["0"], calldatas: ["0x1234"], descriptionHash: HASH };

  it("parses aligned arrays into bigint values", () => {
    expect(parseProposalEnvelope(ok)).toEqual({ targets: [T], values: [0n], calldatas: ["0x1234"], descriptionHash: HASH });
  });

  it("rejects missing, empty or misaligned data", () => {
    expect(parseProposalEnvelope({ ...ok, targets: null })).toBeNull();
    expect(parseProposalEnvelope({ ...ok, targets: [] })).toBeNull();
    expect(parseProposalEnvelope({ ...ok, values: ["0", "1"] })).toBeNull();
    expect(parseProposalEnvelope({ ...ok, calldatas: ["nothex"] })).toBeNull();
    expect(parseProposalEnvelope({ ...ok, descriptionHash: "0x12" })).toBeNull();
    expect(parseProposalEnvelope({ ...ok, targets: ["0xnope"] })).toBeNull();
    expect(parseProposalEnvelope({ ...ok, values: ["-1"] })).toBeNull();
  });
});
