import { beforeAll, describe, expect, it } from "vitest";

import { valuableActions } from "../../ponder.schema";
import { moduleKeys } from "../../src/discovery/module-keys";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";
import { emit } from "../support/ponder-stub";

const EMITTER = "0x00000000000000000000000000000000000000aa";

beforeAll(async () => {
  await import("../../src/index.js");
});

/** A row projected before SHI-238 has no `status`; the next event must not invent the wrong one. */
const statusAfterUpdate = async (legacy: Record<string, unknown>) => {
  const db = createFakeDb();
  db.__seedWindow({ emitterAddress: EMITTER, communityId: 3, moduleKey: moduleKeys.VALUABLE_ACTION_REGISTRY });
  await db.insert(valuableActions).values({
    id: "3:1", communityId: 3, actionId: 1, isActive: false, status: "x", createdAtBlock: 1n, updatedAtBlock: 1n,
    lastEventTxHash: "0x1", lastEventName: "ValuableActionCreated", createdAt: new Date(), updatedAt: new Date(),
  });
  await db.update(valuableActions, { id: "3:1" }).set({ status: null, ...legacy });
  await emit("ValuableActionRegistry:ValuableActionUpdated", fakeEvent({ id: 1n, valuableAction: {} }), { db, network: { chainId: 84532 } });
  return db.__rows(valuableActions)[0].status;
};

describe("fallback status of legacy valuable action rows (SHI-242)", () => {
  it.each([
    ["active", { isActive: true, activatedAtBlock: 2n }],
    ["inactive", { activatedAtBlock: 2n, deactivatedAtBlock: 3n }],
    ["inactive", { activatedAtBlock: 2n }],
    ["inactive", { deactivatedAtBlock: 3n }],
    ["pending", {}],
  ])("is %s for %o", async (expected, legacy) => {
    expect(await statusAfterUpdate(legacy)).toBe(expected);
  });
});
