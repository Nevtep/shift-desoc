import { expect, test } from "vitest";

import { marketplaceOrders } from "../../ponder.schema";
import { createFakeDb } from "../support/fake-indexing-db";
import { get } from "../support/route-client";

import "../../src/commerce/marketplace-handlers";

const ROUTE = "/communities/:communityId/marketplace/orders";
const now = BigInt(Math.floor(Date.now() / 1000));

const order = (orderId: bigint, status: string, deliverBy: bigint | null, buyer = "0xb1") => ({
  id: `1:${orderId}`, communityId: 1, orderId, offerId: 1n, buyer, amount: 5n, currency: "0xc1", status, deliverBy, createdAt: new Date(Number(1000n - orderId) * 1000), txHash: "0x1",
});

test("undelivered orders past their deadline are listed even when the page leaves them out (SHI-336)", async () => {
  const db: any = createFakeDb();
  for (const row of [
    order(1n, "escrowed", now + 1000n),
    order(2n, "fulfilled", now - 100n),
    order(3n, "escrowed", 0n),
    order(4n, "escrowed", null),
    order(5n, "escrowed", now - 100n),
    order(6n, "escrowed", now - 100n, "0xb2"),
  ]) await db.insert(marketplaceOrders).values(row);

  const { body } = await get(ROUTE, db, { communityId: "1" }, { limit: "1" });
  expect(body.orders.map((o: any) => o.orderId)).toEqual(["1"]);
  expect(body.overdue.map((o: any) => o.orderId)).toEqual(["5", "6"]);

  const mine = await get(ROUTE, db, { communityId: "1" }, { account: "0xB2" });
  expect(mine.body.overdue.map((o: any) => o.orderId)).toEqual(["6"]);
});
