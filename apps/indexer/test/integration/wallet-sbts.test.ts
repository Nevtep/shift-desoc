import { describe, expect, it } from "vitest";

import { buildWalletProfileResponse, buildWalletSbtsResponse } from "../../src/profile/sbts";

const W = "0x" + "a".repeat(40);
const COURSE = "0x" + Buffer.from("solidity-101").toString("hex").padEnd(64, "0");
const ROLE = "0x" + Buffer.from("steward").toString("hex").padEnd(64, "0");
const d = (n: number) => new Date(Date.UTC(2026, 0, n));

const sbt = (tokenId: number, kind: string, day: number) => ({ id: `3:${tokenId}`, tokenId, kind, communityId: 3, subject: W, txHash: `0xs${tokenId}`, blockNumber: BigInt(tokenId), issuedAt: d(day) });
const sbts = [sbt(5, "WORK", 1), sbt(9, "CREDENTIAL", 2), sbt(10, "CREDENTIAL", 3), sbt(20, "POSITION", 4), sbt(21, "ROLE", 7), sbt(22, "POSITION", 8), sbt(30, "INVESTMENT", 9)];
const creds = [
  { id: "3:9", communityId: 3, tokenId: 9n, appId: 1n, courseId: COURSE, holder: W, status: "issued", issuedAt: d(2), issuedTxHash: "0xc", issuedBlock: 60n, revokedAt: null, revokedTxHash: null, revocationReason: null, updatedAtBlock: 60n },
  { id: "3:10", communityId: 3, tokenId: 10n, appId: 2n, courseId: COURSE, holder: W, status: "revoked", issuedAt: d(3), issuedTxHash: "0xc2", issuedBlock: 61n, revokedAt: d(6), revokedTxHash: "0xr", revocationReason: "fraud", updatedAtBlock: 70n },
];
const positions = [
  { id: "3:20", communityId: 3, positionTokenId: 20n, appId: 4n, holder: W, roleTypeId: ROLE, status: "closed", outcome: "SUCCESS", roleTokenId: 21n, assignedAt: d(4), assignedTxHash: "0xp", closedAt: d(7), closedTxHash: "0xpc", updatedAtBlock: 80n },
  { id: "3:22", communityId: 3, positionTokenId: 22n, appId: 5n, holder: W, roleTypeId: ROLE, status: "assigned", outcome: null, roleTokenId: null, assignedAt: d(8), assignedTxHash: "0xp2", closedAt: null, closedTxHash: null, updatedAtBlock: 90n },
];

describe("buildWalletSbtsResponse", () => {
  const res = buildWalletSbtsResponse(3, W, { sbts: sbts as any, credentials: creds as any, positions: positions as any });
  const by = (kind: string, id: string) => res.items.find((i) => i.kind === kind && i.tokenId === id)!;

  it("lists every typed SBT, newest first", () => {
    expect(res.items.map((i) => `${i.kind}:${i.tokenId}`)).toEqual([
      "INVESTMENT:30", "POSITION:22", "ROLE:21", "POSITION:20", "CREDENTIAL:10", "CREDENTIAL:9", "WORK:5",
    ]);
  });

  it("overlays revoked credentials and closed positions on their SBTs", () => {
    expect(by("CREDENTIAL", "9").status).toBe("active");
    expect(by("CREDENTIAL", "10")).toMatchObject({ status: "revoked", endedAt: d(6), outcome: null, detail: "fraud" });
    expect(by("POSITION", "20")).toMatchObject({ status: "closed", outcome: "SUCCESS", endedAt: d(7) });
    expect(by("POSITION", "22")).toMatchObject({ status: "active", outcome: null, endedAt: null });
    expect(by("WORK", "5").status).toBe("active");
  });

  it("resolves labels from the course and role type ids", () => {
    expect(by("CREDENTIAL", "9").label).toBe("solidity-101");
    expect(by("POSITION", "22").label).toBe("steward");
  });

  it("links the ROLE token to its position", () => {
    expect(by("ROLE", "21")).toMatchObject({ status: "active", linkedTokenId: "20", label: "steward" });
  });

  it("counts only active tokens per kind", () => {
    expect(res.counts).toEqual({ WORK: 1, CREDENTIAL: 1, POSITION: 1, ROLE: 1, INVESTMENT: 1 });
    expect(res.address).toBe(W);
  });

  it("derives credential, position and role rows when the SBT row is not indexed", () => {
    const derived = buildWalletSbtsResponse(3, W, { sbts: [], credentials: creds as any, positions: positions as any });
    expect(derived.items.map((i) => `${i.kind}:${i.tokenId}`).sort()).toEqual(["CREDENTIAL:10", "CREDENTIAL:9", "POSITION:20", "POSITION:22", "ROLE:21"]);
    expect(derived.items.find((i) => i.kind === "ROLE")).toMatchObject({ issuedAt: d(7) });
  });

  it("is empty for a wallet with no SBTs", () => {
    expect(buildWalletSbtsResponse(3, W, { sbts: [], credentials: [], positions: [] })).toEqual({
      communityId: 3, address: W, counts: { WORK: 0, CREDENTIAL: 0, POSITION: 0, ROLE: 0, INVESTMENT: 0 }, totalPoints: 0, items: [],
    });
  });
});

const types = [{ id: `3:${ROLE}`, communityId: 3, roleTypeId: ROLE, points: 25, active: true, updatedAtBlock: 1n, lastEventTxHash: "0xt", updatedAt: d(1) }];

describe("points and cross-community profile", () => {
  it("carries role-type points on POSITION and ROLE tokens and totals the active ones", () => {
    const res = buildWalletSbtsResponse(3, W, { sbts: sbts as any, credentials: creds as any, positions: positions as any, positionTypes: types as any });
    const pos22 = res.items.find((i) => i.kind === "POSITION" && i.tokenId === "22")!;
    const pos20 = res.items.find((i) => i.kind === "POSITION" && i.tokenId === "20")!;
    expect(pos22.points).toBe(25);
    expect(res.items.find((i) => i.kind === "ROLE")!.points).toBe(25);
    expect(res.items.find((i) => i.kind === "WORK")!.points).toBeNull();
    // active tokens only: POSITION 22 and ROLE 21; the closed position 20 does not count.
    expect(pos20.status).toBe("closed");
    expect(res.totalPoints).toBe(50);
  });

  it("groups a wallet's SBTs per community with counts and points", () => {
    const other = { ...sbts[0], id: "9:1", communityId: 9, tokenId: 1 };
    const profile = buildWalletProfileResponse(W, {
      sbts: [...sbts, other] as any, credentials: creds as any, positions: positions as any, positionTypes: types as any,
    });
    expect(profile.address).toBe(W);
    expect(profile.communities.map((c) => c.communityId)).toEqual([3, 9]);
    expect(profile.communities[0]).toMatchObject({ totalPoints: 50, counts: { WORK: 1, CREDENTIAL: 1, POSITION: 1, ROLE: 1, INVESTMENT: 1 } });
    expect(profile.communities[1]).toMatchObject({ totalPoints: 0, counts: { WORK: 1 } });
    expect(profile.items.every((i) => typeof i.communityId === "number")).toBe(true);
  });

  it("is empty for a wallet with nothing indexed", () => {
    expect(buildWalletProfileResponse(W, { sbts: [], credentials: [], positions: [], positionTypes: [] })).toEqual({ address: W, communities: [], items: [] });
  });
});
