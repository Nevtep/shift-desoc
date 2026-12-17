import { beforeAll, describe, expect, it } from "vitest";

import {
  communities,
  engagementSbts,
  verifierEvents,
  verifierReputation,
  verifiers,
} from "../../ponder.schema";
import { createFlow } from "../support/appeal-flow";
import { createFakeDb } from "../support/fake-indexing-db";
import { get } from "../support/route-client";

const PATH = "/wallets/:address/reputation";
const W = "0x00000000000000000000000000000000000000ab";
const NO_COUNTS = { WORK: 0, CREDENTIAL: 0, POSITION: 0, ROLE: 0, INVESTMENT: 0 };

beforeAll(async () => {
  await import("../../src/profile/sbt-handlers.js");
  await import("../../src/engagements/verification-handlers.js");
});

const at = (day: number) => new Date(Date.UTC(2026, 0, day));

type Flow = ReturnType<typeof createFlow>;

const mint = (db: Flow["db"], tokenId: number, txHash: string, day: number, communityId = 3) =>
  db.insert(engagementSbts).values({
    id: `${communityId}:${tokenId}`, tokenId, kind: "WORK", communityId, subject: W.toUpperCase().replace("0X", "0x"), txHash, blockNumber: 1n, issuedAt: at(day),
  });

const seed = async () => {
  const flow = createFlow();
  const { db } = flow;
  await db.insert(communities).values({ id: 3, chainId: 84532, name: "Alpha", metadataUri: null, parentCommunityId: 0, creator: W, active: null, createdAt: at(1) });
  await mint(db, 1, "0xsame", 3);
  await mint(db, 2, "0xsame", 3);
  // Community 8: a verifier with votes and no SBT. Community 9: a roster verifier with nothing resolved yet.
  await db.insert(verifierReputation).values({ id: `8:${W}`, communityId: 8, verifier: W, votes: 4, matches: 3, missed: 1, accuracyBps: 7500, updatedAt: at(9) });
  await db.insert(verifiers).values({
    id: `9:${W}`, communityId: 9, verifier: W, power: 1n, isBanned: false, banReasonCid: null, lastEventName: "VerifierGranted", lastEventTxHash: "0x1", lastEventBlock: 1n, updatedAt: at(7),
  });
  await db.insert(verifierEvents).values({ id: "e", communityId: 8, verifier: W, kind: "GRANTED", txHash: "0x1", logIndex: 0, blockNumber: 1n, occurredAt: at(5) });
  return db;
};

describe("GET /wallets/:address/reputation (SHI-325)", () => {
  it("aggregates SBT counts and verifier accuracy per community", async () => {
    const { body } = await get(PATH, await seed(), { address: W.toUpperCase().replace("0X", "0x") });

    expect(body).toEqual({
      address: W,
      communities: [
        { communityId: 3, communityName: "Alpha", counts: { ...NO_COUNTS, WORK: 2 }, reputationPoints: null, verifier: null, firstSeenAt: at(3).toISOString() },
        {
          communityId: 8, communityName: null, counts: NO_COUNTS, reputationPoints: null,
          verifier: { votes: 4, matches: 3, missed: 1, accuracyBps: 7500 }, firstSeenAt: at(5).toISOString(),
        },
        {
          communityId: 9, communityName: null, counts: NO_COUNTS, reputationPoints: null,
          verifier: { votes: 0, matches: 0, missed: 0, accuracyBps: null }, firstSeenAt: null,
        },
      ],
    });
  });

  it("answers 200 with no communities for an unknown wallet and 400 for a malformed one", async () => {
    const db = createFakeDb();
    expect(await get(PATH, db, { address: W })).toEqual({ status: 200, body: { address: W, communities: [] } });
    expect((await get(PATH, db, { address: "nope" })).status).toBe(400);
  });
});
