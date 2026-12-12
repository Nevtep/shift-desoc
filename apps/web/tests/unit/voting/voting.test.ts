import { describe, expect, it } from "vitest";

import { assessDelegation, formatVotes } from "../../../lib/voting/voting";

const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
const ZERO = "0x0000000000000000000000000000000000000000";

describe("assessDelegation", () => {
  it("reports undelegated when delegate is the zero address", () => {
    expect(assessDelegation(A, ZERO, 5n)).toEqual({ status: "undelegated", needsAction: true });
  });
  it("reports self when delegated to own address (case-insensitive)", () => {
    expect(assessDelegation(A, A.toUpperCase().replace("0X", "0x"), 5n)).toEqual({ status: "self", needsAction: false });
  });
  it("reports other with the delegatee", () => {
    expect(assessDelegation(A, B, 5n)).toEqual({ status: "other", delegatee: B, needsAction: false });
  });
  it("does not require action when the account holds no tokens", () => {
    expect(assessDelegation(A, ZERO, 0n)).toEqual({ status: "undelegated", needsAction: false });
  });
});

describe("formatVotes", () => {
  it("formats with decimals and trims trailing zeros", () => {
    expect(formatVotes(1_500_000_000_000_000_000n, 18)).toBe("1.5");
    expect(formatVotes(2_000_000_000_000_000_000n, 18)).toBe("2");
    expect(formatVotes(0n, 18)).toBe("0");
  });
});
