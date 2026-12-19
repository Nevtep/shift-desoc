import { beforeEach, describe, expect, test } from "vitest";
import { positions } from "../../ponder.schema";
import { emit } from "../support/ponder-stub";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";

import "../../src/positions/position-handlers";

const PM = "0x9a00000000000000000000000000000000000001";
const HOLDER = "0xAbC0000000000000000000000000000000000002";
const ROLE = `0x${"AB".repeat(32)}`;
let db: any;
const context = () => ({ db, network: { chainId: 84532 }, client: {} });
const appoint = () =>
  emit("PositionManager:PositionAppointed", fakeEvent({ holder: HOLDER, roleTypeId: ROLE, positionTokenId: 9n }, { emitter: PM }), context());

beforeEach(() => {
  db = createFakeDb();
  db.__seedWindow({ emitterAddress: PM, communityId: 3, moduleKey: "POSITION_MANAGER" });
});

describe("appointed positions", () => {
  test("an appointment becomes an assigned position with no application (appId 0)", async () => {
    await appoint();
    expect(db.__rows(positions)).toEqual([
      expect.objectContaining({ id: "3:9", communityId: 3, positionTokenId: 9n, appId: 0n, holder: HOLDER.toLowerCase(), roleTypeId: ROLE.toLowerCase(), status: "assigned" }),
    ]);
  });

  test("closing it works like any position, and a replay does not reopen it", async () => {
    await appoint();
    await emit("PositionManager:PositionClosed", fakeEvent({ positionTokenId: 9n, outcome: 1, endedAt: 1_700_000_100n, roleTokenId: 0n }, { emitter: PM, logIndex: 1 }), context());
    await appoint();
    expect(db.__rows(positions)[0]).toMatchObject({ status: "closed", outcome: "NEUTRAL" });
  });
});
