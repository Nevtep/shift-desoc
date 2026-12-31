import { describe, expect, it } from "vitest";

import {
  communityDisplayName,
  isWalletAddress,
  parseWalletReputation,
  publicProfilePath,
  walletReputationPath
} from "../../../lib/profile/reputation";

const W = "0x" + "a".repeat(40);

describe("paths and address validation", () => {
  it("builds the documented endpoint and the public route with a lowercase address", () => {
    expect(walletReputationPath(W.toUpperCase().replace("0X", "0x"))).toBe(`/wallets/${W}/reputation`);
    expect(publicProfilePath("0x" + "A".repeat(40))).toBe(`/profile/${W}`);
  });
  it("accepts only 20-byte hex addresses", () => {
    expect(isWalletAddress(W)).toBe(true);
    expect(isWalletAddress("0x123")).toBe(false);
    expect(isWalletAddress("nope")).toBe(false);
  });
});

describe("parseWalletReputation", () => {
  it("reads communities with counts, nullable points, verifier object and names", () => {
    const parsed = parseWalletReputation({
      address: W,
      communities: [
        {
          communityId: 3,
          communityName: "Alpha",
          counts: { WORK: 2, POSITION: 1 },
          reputationPoints: 50,
          verifier: { votes: 4, matches: 3, missed: 1, accuracyBps: 7500 },
          firstSeenAt: "2026-01-01T00:00:00.000Z"
        },
        { communityId: 9, communityName: null, counts: { CREDENTIAL: 1 }, reputationPoints: null, verifier: null, firstSeenAt: null }
      ]
    });
    expect(parsed?.address).toBe(W);
    expect(parsed?.communities).toHaveLength(2);
    expect(parsed?.communities[0]).toMatchObject({
      communityId: 3,
      communityName: "Alpha",
      counts: { WORK: 2, POSITION: 1 },
      reputationPoints: 50,
      verifier: { votes: 4, matches: 3, missed: 1, accuracyBps: 7500 },
      firstSeenAt: "2026-01-01T00:00:00.000Z"
    });
    expect(parsed?.communities[1]).toMatchObject({ communityName: null, reputationPoints: null, verifier: null });
  });
  it("accepts an empty communities list (wallet with no activity) and rejects malformed bodies", () => {
    expect(parseWalletReputation({ address: W, communities: [] })).toEqual({ address: W, communities: [] });
    expect(parseWalletReputation(null)).toBeNull();
    expect(parseWalletReputation({ address: W })).toBeNull();
  });
  it("keeps absent fields absent instead of fabricating zeros", () => {
    const parsed = parseWalletReputation({ address: W, communities: [{ communityId: 3, counts: {} }] });
    expect(parsed?.communities[0]).toMatchObject({ communityName: null, reputationPoints: null, verifier: null, firstSeenAt: null });
    expect(parsed?.communities[0].counts).toEqual({});
  });
  it("drops community entries without a valid id", () => {
    expect(parseWalletReputation({ address: W, communities: [{ communityId: "x" }, { communityId: 4, counts: {} }] })?.communities).toHaveLength(1);
  });
});

describe("communityDisplayName", () => {
  it("uses the projected name, else a numbered fallback", () => {
    expect(communityDisplayName({ communityId: 3, communityName: "  Alpha " })).toBe("Alpha");
    expect(communityDisplayName({ communityId: 3, communityName: null })).toBe("Community #3");
    expect(communityDisplayName({ communityId: 3, communityName: "  " })).toBe("Community #3");
  });
});
