import { describe, expect, it } from "vitest";

import { describePending, isZeroRef, normalizeProposer } from "../../../../lib/valuable-actions/pending";

const MEMBER = "0x00000000000000000000000000000000000000aa";
const OTHER = "0x00000000000000000000000000000000000000bb";

describe("pending valuable action state", () => {
  it("lets the proposer cancel at any time, case-insensitively", () => {
    const state = describePending({ proposer: MEMBER, expiresAt: 2000 }, 1000, MEMBER.toUpperCase().replace("0X", "0x"));
    expect(state).toEqual({ expired: false, canCancel: true });
  });

  it("does not let another wallet cancel before expiry", () => {
    expect(describePending({ proposer: MEMBER, expiresAt: 2000 }, 1000, OTHER)).toEqual({ expired: false, canCancel: false });
  });

  it("lets any connected wallet cancel once expired, but nobody when disconnected", () => {
    expect(describePending({ proposer: MEMBER, expiresAt: 2000 }, 2000, OTHER)).toEqual({ expired: true, canCancel: true });
    expect(describePending({ proposer: MEMBER, expiresAt: 2000 }, 2000, undefined)).toEqual({ expired: true, canCancel: false });
  });

  it("treats expiresAt 0 (authority proposals) as never expiring", () => {
    expect(describePending({ proposer: null, expiresAt: 0 }, 9_999_999_999, OTHER)).toEqual({ expired: false, canCancel: false });
  });

  it("maps the zero address proposer and the zero ref to nothing", () => {
    expect(normalizeProposer("0x0000000000000000000000000000000000000000")).toBeNull();
    expect(normalizeProposer(MEMBER)).toBe(MEMBER);
    expect(isZeroRef(`0x${"0".repeat(64)}`)).toBe(true);
    expect(isZeroRef(`0x${"0".repeat(63)}1`)).toBe(false);
  });
});
