import { beforeEach, describe, expect, test } from "vitest";

import { sbtAddOnFailures, sbtAddOns, unmappedEmitterAlerts } from "../../ponder.schema";
import { emit } from "../support/ponder-stub";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";
import { get } from "../support/route-client";

import "../../src/sbt-add-ons/handlers";

const SBT = "0x5b70000000000000000000000000000000000001";
const ADD_ON = "0xAdd0000000000000000000000000000000000002";
const OTHER = "0xadd0000000000000000000000000000000000003";
let db: any;
const context = () => ({ db, network: { chainId: 84532 }, client: {} });

beforeEach(() => {
  db = createFakeDb();
  db.__seedWindow({ emitterAddress: SBT, communityId: 3, moduleKey: "VALUABLE_ACTION_SBT" });
});

const added = (addOn = ADD_ON, over = {}) =>
  emit("ValuableActionSBT:AddOnAdded", fakeEvent({ addOn }, { emitter: SBT, ...over }), context());
const removed = (addOn = ADD_ON, over = {}) =>
  emit("ValuableActionSBT:AddOnRemoved", fakeEvent({ addOn }, { emitter: SBT, ...over }), context());
const failed = (args: Record<string, unknown>, over = {}) =>
  emit("ValuableActionSBT:AddOnFailed", fakeEvent(args, { emitter: SBT, ...over }), context());

describe("add-on registration", () => {
  test("AddOnAdded creates an active row attributed to the SBT's community", async () => {
    await added(ADD_ON, { block: 120, ts: 1_700_000_100 });
    expect(db.__rows(sbtAddOns)).toEqual([
      expect.objectContaining({
        id: `3:${ADD_ON.toLowerCase()}`,
        communityId: 3,
        addOn: ADD_ON.toLowerCase(),
        active: true,
        removedAt: null,
        updatedAtBlock: 120n,
      }),
    ]);
    expect(db.__rows(sbtAddOns)[0].addedAt).toEqual(new Date(1_700_000_100_000));
  });

  test("AddOnRemoved deactivates the row and stamps removedAt", async () => {
    await added();
    await removed(ADD_ON, { block: 130, ts: 1_700_000_200, logIndex: 1 });
    expect(db.__rows(sbtAddOns)).toHaveLength(1);
    expect(db.__rows(sbtAddOns)[0]).toMatchObject({ active: false, updatedAtBlock: 130n });
    expect(db.__rows(sbtAddOns)[0].removedAt).toEqual(new Date(1_700_000_200_000));
  });

  test("re-registering after a removal reactivates it and clears removedAt", async () => {
    await added();
    await removed();
    await added(ADD_ON, { block: 140, logIndex: 2 });
    expect(db.__rows(sbtAddOns)[0]).toMatchObject({ active: true, removedAt: null });
  });

  test("a replayed AddOnAdded does not duplicate the row", async () => {
    await added();
    await added();
    expect(db.__rows(sbtAddOns)).toHaveLength(1);
  });

  test("an unmapped emitter projects nothing and raises the existing alert", async () => {
    await emit("ValuableActionSBT:AddOnAdded", fakeEvent({ addOn: ADD_ON }, { emitter: "0x00000000000000000000000000000000000000ee" }), context());
    expect(db.__rows(sbtAddOns)).toEqual([]);
    expect(db.__rows(unmappedEmitterAlerts).length).toBeGreaterThan(0);
  });
});

describe("add-on failures", () => {
  test("AddOnFailed records the add-on, token and whether it was an ending", async () => {
    await failed({ addOn: ADD_ON, tokenId: 7n, ended: true }, { tx: "0xfee1", logIndex: 4, block: 150 });
    expect(db.__rows(sbtAddOnFailures)).toEqual([
      expect.objectContaining({
        communityId: 3,
        addOn: ADD_ON.toLowerCase(),
        tokenId: 7,
        ended: true,
        txHash: "0xfee1",
        blockNumber: 150n,
      }),
    ]);
  });

  test("two failures in one transaction are kept apart and a replay is idempotent", async () => {
    await failed({ addOn: ADD_ON, tokenId: 7n, ended: false }, { tx: "0xfee1", logIndex: 4 });
    await failed({ addOn: OTHER, tokenId: 7n, ended: false }, { tx: "0xfee1", logIndex: 5 });
    await failed({ addOn: OTHER, tokenId: 7n, ended: false }, { tx: "0xfee1", logIndex: 5 });
    expect(db.__rows(sbtAddOnFailures)).toHaveLength(2);
  });
});

describe("add-on API", () => {
  test("lists a community's add-ons, active first filter by status", async () => {
    await added(ADD_ON);
    await added(OTHER, { logIndex: 1 });
    await removed(OTHER, { logIndex: 2 });
    const all = await get("/communities/:communityId/sbt-add-ons", db, { communityId: "3" });
    expect(all.status).toBe(200);
    expect(all.body.items).toHaveLength(2);
    const active = await get("/communities/:communityId/sbt-add-ons", db, { communityId: "3" }, { active: "true" });
    expect(active.body.items.map((i: any) => i.addOn)).toEqual([ADD_ON.toLowerCase()]);
  });

  test("lists recent failures with bigint-safe JSON and rejects a bad community id", async () => {
    await failed({ addOn: ADD_ON, tokenId: 7n, ended: false }, { tx: "0xfee1" });
    const res = await get("/communities/:communityId/sbt-add-on-failures", db, { communityId: "3" });
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({ tokenId: 7, ended: false, blockNumber: "100" });
    const bad = await get("/communities/:communityId/sbt-add-ons", db, { communityId: "x" });
    expect(bad.status).toBe(400);
  });

  test("another community sees none of them", async () => {
    await added();
    const res = await get("/communities/:communityId/sbt-add-ons", db, { communityId: "4" });
    expect(res.body.items).toEqual([]);
  });
});
