import { beforeEach, describe, expect, test } from "vitest";
import { orderClaims } from "../../ponder.schema";
import { emit } from "../support/ponder-stub";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";

import "../../src/commerce/claims-handlers";
import "../../src/commerce/disputes-handlers";

const CD = "0xcd00000000000000000000000000000000000001";
const BUYER = "0xa4b0000000000000000000000000000000000002";
let db: any;
const context = () => ({ db, network: { chainId: 84532 }, client: {} });
const send = (name: string, args: Record<string, unknown>, logIndex: number) =>
  emit(`CommerceDisputes:${name}`, fakeEvent(args, { emitter: CD, logIndex }), context());
const claim = () => db.__rows(orderClaims)[0];
const claimOrder = () => send("OrderClaimed", { orderId: 7n, buyer: BUYER, amount: 10n, evidenceURI: "ipfs://e", answerBy: 100n }, 0);
const toJury = () => send("DisputeOpened", { disputeId: 1n, disputeType: 0, relatedId: 7n, communityId: 1n, buyer: BUYER, seller: CD, amount: 10n }, 2);
const cancel = () => send("OrderDisputeCancelled", { orderId: 7n, disputeId: 1n, answerBy: 200n }, 3);

beforeEach(() => {
  db = createFakeDb();
  db.__seedWindow({ emitterAddress: CD, communityId: 1, moduleKey: "COMMERCE_DISPUTES" });
});

describe("a claim sent to the jury", () => {
  test("is at_jury once its dispute opens", async () => {
    await claimOrder();
    await toJury();
    expect(claim().status).toBe("at_jury");
  });

  test("returns to open when the dispute is cancelled and there was no counteroffer", async () => {
    await claimOrder();
    await toJury();
    await cancel();
    expect(claim()).toMatchObject({ status: "open", answerBy: 200n });
  });

  test("returns to offered when the dispute is cancelled after a counteroffer (the buyer answers again)", async () => {
    await claimOrder();
    await send("OrderClaimOffered", { orderId: 7n, responder: CD, offer: 4n, answerBy: 150n }, 1);
    await toJury();
    await cancel();
    expect(claim()).toMatchObject({ status: "offered", offer: 4n });
  });
});
