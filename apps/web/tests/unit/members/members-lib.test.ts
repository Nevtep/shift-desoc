import { keccak256, stringToBytes } from "viem";
import { describe, expect, it } from "vitest";

import { MEMBERSHIP_INVITES_KEY } from "../../../lib/community-extension-modules";
import {
  MEMBER_COURSE_ID,
  buildJoinLink,
  effectiveInviteStatus,
  shortAddress,
} from "../../../lib/members/members";

describe("members lib", () => {
  it("uses the on-chain community-member course id (bytes32 text) and registry key", () => {
    expect(MEMBER_COURSE_ID).toBe("0x636f6d6d756e6974792d6d656d62657200000000000000000000000000000000");
    expect(MEMBERSHIP_INVITES_KEY).toBe(keccak256(stringToBytes("membershipInvites")));
  });

  it("builds the invite link to the join page", () => {
    expect(buildJoinLink(7, "https://manager.shift.app")).toBe("https://manager.shift.app/communities/7/join");
    expect(buildJoinLink(7, "")).toBe("/communities/7/join");
  });

  it("marks an open invite past its expiry as expired", () => {
    expect(effectiveInviteStatus({ status: "open", expiresAt: "100" }, 99)).toBe("open");
    expect(effectiveInviteStatus({ status: "open", expiresAt: "100" }, 101)).toBe("expired");
    expect(effectiveInviteStatus({ status: "accepted", expiresAt: "100" }, 101)).toBe("accepted");
  });

  it("shortens addresses", () => {
    expect(shortAddress("0x00000000000000000000000000000000000000a1")).toBe("0x0000…00a1");
  });
});
