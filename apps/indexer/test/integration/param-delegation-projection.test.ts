import { describe, expect, it } from "vitest";

import { buildParamChangeId, formatParamValue } from "../../src/params/params";
import { reduceDelegation, reduceDelegateVotes } from "../../src/governance/delegation";

const alice = "0x00000000000000000000000000000000000000A1";
const bob = "0x00000000000000000000000000000000000000B2";

describe("param change projection", () => {
  it("builds a unique id per log", () => {
    expect(buildParamChangeId("0xabc", 3)).toBe("0xabc:3");
  });
  it("formats values by kind", () => {
    expect(formatParamValue("uint", 42n)).toBe("42");
    expect(formatParamValue("bool", true)).toBe("true");
    expect(formatParamValue("addressArray", [alice, bob])).toBe(`${alice.toLowerCase()},${bob.toLowerCase()}`);
    expect(formatParamValue("addressArray", [])).toBe("");
  });
});

describe("delegation projection", () => {
  it("DelegateChanged records the latest delegatee (lowercase)", () => {
    const first = reduceDelegation(null, { communityId: 1, delegator: alice, delegatee: bob, blockNumber: 5n, txHash: "0x1" });
    expect(first).toMatchObject({ delegator: alice.toLowerCase(), delegatee: bob.toLowerCase() });
    const second = reduceDelegation(first, { communityId: 1, delegator: alice, delegatee: alice, blockNumber: 9n, txHash: "0x2" });
    expect(second.delegatee).toBe(alice.toLowerCase());
  });
  it("ignores an older event than the stored state", () => {
    const state = reduceDelegation(null, { communityId: 1, delegator: alice, delegatee: bob, blockNumber: 9n, txHash: "0x2" });
    const stale = reduceDelegation(state, { communityId: 1, delegator: alice, delegatee: alice, blockNumber: 5n, txHash: "0x1" });
    expect(stale).toEqual(state);
  });
  it("DelegateVotesChanged stores the new vote total", () => {
    const v = reduceDelegateVotes(null, { communityId: 1, delegate: bob, previousVotes: 0n, newVotes: 7n, blockNumber: 5n, txHash: "0x1" });
    expect(v).toMatchObject({ delegate: bob.toLowerCase(), votes: 7n });
    const later = reduceDelegateVotes(v, { communityId: 1, delegate: bob, previousVotes: 7n, newVotes: 3n, blockNumber: 6n, txHash: "0x2" });
    expect(later.votes).toBe(3n);
  });
});
