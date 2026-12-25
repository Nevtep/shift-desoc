import { beforeAll, describe, expect, it } from "vitest";

import { engagements, proposals, proposalVotes, valuableActions } from "../../ponder.schema";
import { createFakeDb } from "../support/fake-indexing-db";
import { get } from "../support/route-client";

beforeAll(async () => {
  await import("../../src/index.js");
});

const at = new Date("2026-01-01T00:00:00Z");

describe("routes that return bigint columns", () => {
  it("encodes engagement block numbers", async () => {
    const db = createFakeDb();
    await db.insert(engagements).values({
      id: "3:7", engagementId: 7, communityId: 3, valuableActionId: 1, participant: "0xab", status: "PENDING", submittedAt: at, lastEventBlock: 10n,
    });

    const { body } = await get("/engagements", db, {});
    expect(body.items).toMatchObject([{ lastEventBlock: "10" }]);
  });

  it("encodes valuable action block numbers in the list and the detail", async () => {
    const db = createFakeDb();
    await db.insert(valuableActions).values({
      id: "3:1", communityId: 3, actionId: 1, isActive: false, status: "pending", createdAtBlock: 1n, updatedAtBlock: 2n,
      lastEventTxHash: "0x1", lastEventName: "ValuableActionCreated", createdAt: at, updatedAt: at,
    });

    const list = await get("/communities/:communityId/valuable-actions", db, { communityId: "3" });
    expect(list.body.items).toMatchObject([{ createdAtBlock: "1", updatedAtBlock: "2" }]);
    const detail = await get("/communities/:communityId/valuable-actions/:actionId", db, { communityId: "3", actionId: "1" });
    expect(detail.body.item).toMatchObject({ createdAtBlock: "1" });
  });

  it("encodes proposal vote weights", async () => {
    const db = createFakeDb();
    await db.insert(proposals).values({
      id: "3:9", proposalId: "9", communityId: 3, proposer: "0xab", targets: [], values: [], calldatas: [], state: "Active", createdAt: at,
    });
    await db.insert(proposalVotes).values({ id: "3:9:0xab", communityId: 3, proposalId: "9", voter: "0xab", weight: 5n, castAt: at });

    const { body } = await get("/proposals/:id", db, { id: "3:9" });
    expect(body.votes).toMatchObject([{ weight: "5" }]);
  });
});
