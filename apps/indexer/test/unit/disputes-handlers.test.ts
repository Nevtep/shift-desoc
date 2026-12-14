import { beforeEach, describe, expect, test } from "vitest";
import { commerceDisputes, disputeArbitrations } from "../../ponder.schema";
import { emit } from "../support/ponder-stub";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";

import "../../src/commerce/disputes-handlers";

const CD = "0xcd00000000000000000000000000000000000001";
const ARB_A = "0xa4b0000000000000000000000000000000000002";
const ARB_B = "0xa4b0000000000000000000000000000000000003";
let db: any;
const context = () => ({ db, network: { chainId: 84532 }, client: {} });

const seedDispute = (disputeId: bigint) =>
  db.insert(commerceDisputes).values({ id: `1:${disputeId}`, communityId: 1, disputeId, status: "open", outcome: "none", amount: 10n, disputeType: "order", relatedId: 1n, buyer: ARB_A, seller: ARB_B, openedAt: new Date(0) });

beforeEach(async () => {
  db = createFakeDb();
  db.__seedWindow({ emitterAddress: CD, communityId: 1, moduleKey: "COMMERCE_DISPUTES" });
  await seedDispute(1n);
  await seedDispute(2n);
});

const request = (arbitrator: string, arbitratorId: bigint, ours: bigint, logIndex: number) =>
  emit("CommerceDisputes:DisputeRequest", fakeEvent({ _arbitrator: arbitrator, _arbitratorDisputeID: arbitratorId, _externalDisputeID: ours, _templateId: 0n, _templateUri: "" }, { emitter: CD, logIndex }), context());

describe("ERC-792 arbitrator ids are unique per arbitrator", () => {
  test("two arbitrators with the same dispute id keep separate links and rulings", async () => {
    await request(ARB_A, 1n, 1n, 1);
    await request(ARB_B, 1n, 2n, 2);
    expect(db.__rows(disputeArbitrations)).toHaveLength(2);
    await emit("CommerceDisputes:Ruling", fakeEvent({ _arbitrator: ARB_B, _disputeID: 1n, _ruling: 2n }, { emitter: CD, logIndex: 3 }), context());
    const rows = db.__rows(commerceDisputes);
    expect(rows.find((r: any) => r.disputeId === 2n).ruling).toBe(2n);
    expect(rows.find((r: any) => r.disputeId === 1n).ruling ?? null).toBeNull();
  });
});

describe("the raw ruling is a uint256", () => {
  test("a ruling beyond 32 bits is stored exactly, not truncated to a JS integer", async () => {
    await request(ARB_A, 7n, 1n, 1);
    const huge = 2n ** 200n + 5n;
    await emit("CommerceDisputes:Ruling", fakeEvent({ _arbitrator: ARB_A, _disputeID: 7n, _ruling: huge }, { emitter: CD, logIndex: 2 }), context());
    expect(db.__rows(commerceDisputes).find((r: any) => r.disputeId === 1n).ruling).toBe(huge);
  });
});
