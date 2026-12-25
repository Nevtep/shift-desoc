import { describe, expect, it } from "vitest";

import {
  MEMBER_COURSE_ID,
  buildMemberId,
  reduceInvite,
  reduceMember,
} from "../../src/membership/members";

const base = { blockNumber: 10n, txHash: "0x1" };
const alice = "0x00000000000000000000000000000000000000a1";
const bob = "0x00000000000000000000000000000000000000b2";

describe("member projection", () => {
  it("encodes the community-member course id as bytes32 text", () => {
    expect(MEMBER_COURSE_ID).toBe(
      "0x636f6d6d756e6974792d6d656d626572000000000000000000000000000000"
        .padEnd(66, "0")
    );
  });

  it("builds a community-scoped lowercase id", () => {
    expect(buildMemberId(3, alice.toUpperCase().replace("0X", "0x"))).toBe(`3:${alice}`);
  });

  it("request -> issued -> revoked -> re-request", () => {
    const requested = reduceMember(null, { kind: "applied", communityId: 1, account: alice, appId: 5n, ...base });
    expect(requested.status).toBe("requested");
    const member = reduceMember(requested, { kind: "issued", communityId: 1, account: alice, tokenId: 9n, ...base });
    expect(member.status).toBe("member");
    expect(member.tokenId).toBe(9n);
    const revoked = reduceMember(member, { kind: "revoked", account: alice, tokenId: 9n, communityId: 1, ...base });
    expect(revoked.status).toBe("revoked");
    const again = reduceMember(revoked, { kind: "applied", communityId: 1, account: alice, appId: 6n, ...base });
    expect(again.status).toBe("requested");
  });

  it("ignores a revocation of a token that is not the current membership", () => {
    const member = reduceMember(null, { kind: "issued", communityId: 1, account: alice, tokenId: 9n, ...base });
    const same = reduceMember(member, { kind: "revoked", account: alice, tokenId: 4n, communityId: 1, ...base });
    expect(same.status).toBe("member");
  });

  it("an application never downgrades an existing member", () => {
    const member = reduceMember(null, { kind: "issued", communityId: 1, account: alice, tokenId: 9n, ...base });
    expect(reduceMember(member, { kind: "applied", communityId: 1, account: alice, appId: 7n, ...base }).status).toBe("member");
  });

  it("invites go open -> accepted or cancelled", () => {
    const open = reduceInvite(null, {
      kind: "sent", communityId: 1, invitee: bob, inviter: alice, expiresAt: 1000n, ...base,
    });
    expect(open.status).toBe("open");
    expect(reduceInvite(open, { kind: "accepted", communityId: 1, invitee: bob, inviter: alice, tokenId: 2n, ...base }).status).toBe("accepted");
    expect(reduceInvite(open, { kind: "cancelled", communityId: 1, invitee: bob, inviter: alice, ...base }).status).toBe("cancelled");
  });
});
