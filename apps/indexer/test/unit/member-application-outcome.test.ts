import { describe, expect, it } from "vitest";

import { reduceMember, type MemberState } from "../../src/membership/members";

const requested = (): MemberState =>
  reduceMember(null, { kind: "applied", communityId: 1, account: "0xAB", appId: 5n, blockNumber: 1n, txHash: "0x1" });

describe("member application outcomes (SHI-282)", () => {
  it("a rejected application leaves the requested state", () => {
    const m = reduceMember(requested(), { kind: "closed", outcome: "rejected", communityId: 1, account: "0xab", appId: 5n, blockNumber: 2n, txHash: "0x2" });
    expect(m.status).toBe("rejected");
  });

  it("a withdrawn application leaves the requested state", () => {
    const m = reduceMember(requested(), { kind: "closed", outcome: "withdrawn", communityId: 1, account: "0xab", appId: 5n, blockNumber: 2n, txHash: "0x2" });
    expect(m.status).toBe("withdrawn");
  });

  it("never touches an active member or a newer application", () => {
    const member = reduceMember(requested(), { kind: "issued", communityId: 1, account: "0xab", tokenId: 9n, blockNumber: 3n, txHash: "0x3" });
    expect(reduceMember(member, { kind: "closed", outcome: "rejected", communityId: 1, account: "0xab", appId: 5n, blockNumber: 4n, txHash: "0x4" }).status).toBe("member");
    expect(reduceMember(requested(), { kind: "closed", outcome: "rejected", communityId: 1, account: "0xab", appId: 4n, blockNumber: 4n, txHash: "0x4" }).status).toBe("requested");
  });
});
