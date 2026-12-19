import { toFunctionSelector } from "viem";
import { beforeEach, describe, expect, test } from "vitest";

import { sbtAddonFailures, sbtAddons, unmappedEmitterAlerts } from "../../ponder.schema";
import { emit } from "../support/ponder-stub";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";
import { get } from "../support/route-client";

import "../../src/engagements/sbt-addon-handlers";

const SBT = "0x5b70000000000000000000000000000000000001";
const ADDON = "0xAdd0000000000000000000000000000000000002";
const OTHER = "0xadd0000000000000000000000000000000000003";
const ISSUED = toFunctionSelector("onTokenIssued(uint256,address)");
const ENDED = toFunctionSelector("onTokenEnded(uint256,address)");

let db: any;
let log = 0;
const context = () => ({ db, network: { chainId: 84532 } });
const send = (name: string, args: Record<string, unknown>, ts = 1_700_000_000, emitter = SBT) =>
  emit(`ValuableActionSBT:${name}`, fakeEvent(args, { emitter, logIndex: ++log, ts }), context());
const row = (addon: string) => db.__rows(sbtAddons).find((r: any) => r.addon === addon.toLowerCase());

beforeEach(() => {
  db = createFakeDb();
  db.__seedWindow({ emitterAddress: SBT, communityId: 1, moduleKey: "VALUABLE_ACTION_SBT" });
});

describe("SBT add-ons (SHI-329)", () => {
  test("adding, removing and adding again keeps one row with the current state", async () => {
    await send("AddonAdded", { addon: ADDON });
    expect(row(ADDON)).toMatchObject({ communityId: 1, active: true, failedCalls: 0 });
    await send("AddonRemoved", { addon: ADDON });
    expect(row(ADDON)).toMatchObject({ active: false });
    await send("AddonAdded", { addon: ADDON });
    expect(row(ADDON)).toMatchObject({ active: true });
    expect(db.__rows(sbtAddons)).toHaveLength(1);
  });

  test("every failed notice is kept, so each one can be repaired, and re-adding does not erase them", async () => {
    await send("AddonAdded", { addon: ADDON });
    await send("AddonCallFailed", { addon: ADDON, tokenId: 7n, notice: ISSUED });
    await send("AddonCallFailed", { addon: ADDON, tokenId: 9n, notice: ENDED }, 1_700_000_500);
    await send("AddonRemoved", { addon: ADDON });
    await send("AddonAdded", { addon: ADDON });
    expect(row(ADDON)).toMatchObject({ active: true, failedCalls: 2 });
    const res = await get("/communities/:communityId/addon-failures", db, { communityId: "1" });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({ addon: ADDON.toLowerCase(), tokenId: "7", notice: "issued" }),
      expect.objectContaining({ addon: ADDON.toLowerCase(), tokenId: "9", notice: "ended", failedAt: "2023-11-14T22:21:40.000Z" }),
    ]);
    const page = await get("/communities/:communityId/addon-failures", db, { communityId: "1" }, { limit: "1" });
    expect(page.body.items).toHaveLength(1);
    expect((await get("/communities/:communityId/addon-failures", db, { communityId: "x" })).status).toBe(400);
  });

  test("an SBT contract of no community changes nothing", async () => {
    await send("AddonAdded", { addon: ADDON }, undefined, "0xbad0000000000000000000000000000000000004");
    await send("AddonCallFailed", { addon: ADDON, tokenId: 7n, notice: ISSUED }, undefined, "0xbad0000000000000000000000000000000000004");
    expect(db.__rows(sbtAddons)).toHaveLength(0);
    expect(db.__rows(sbtAddonFailures)).toHaveLength(0);
    expect(db.__rows(unmappedEmitterAlerts)).toHaveLength(2);
  });

  test("the endpoint lists the community's add-ons", async () => {
    await send("AddonAdded", { addon: ADDON });
    await send("AddonAdded", { addon: OTHER });
    await send("AddonRemoved", { addon: OTHER });
    const res = await get("/communities/:communityId/addons", db, { communityId: "1" });
    expect(res.status).toBe(200);
    expect(res.body.items.map((i: any) => [i.addon, i.active])).toEqual(expect.arrayContaining([[ADDON.toLowerCase(), true], [OTHER, false]]));
    expect((await get("/communities/:communityId/addons", db, { communityId: "x" })).status).toBe(400);
  });
});
