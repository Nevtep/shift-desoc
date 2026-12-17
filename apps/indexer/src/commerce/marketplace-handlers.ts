import { desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { marketplaceOrders } from "../../ponder.schema";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { summarizeOrders, type OrderStatus } from "./marketplace";

const orderKey = (communityId: number, orderId: bigint) => `${communityId}:${orderId}`;

ponder.on("Marketplace:OrderCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  const orderId = BigInt(event.args.orderId);
  await context.db
    .insert(marketplaceOrders)
    .values({
      id: orderKey(resolved.communityId, orderId),
      communityId: resolved.communityId,
      orderId,
      offerId: BigInt(event.args.offerId),
      buyer: String(event.args.buyer).toLowerCase(),
      amount: BigInt(event.args.amount),
      status: "escrowed",
      deliverBy: BigInt(event.args.deliverBy),
      createdAt: toDate(BigInt(event.block.timestamp)),
      txHash: String(event.transaction.hash),
    })
    .onConflictDoNothing();
});

async function setStatus(
  context: Parameters<Parameters<typeof ponder.on>[1]>[0]["context"],
  communityId: number,
  orderId: bigint,
  patch: Record<string, unknown>,
) {
  await context.db.update(marketplaceOrders, { id: orderKey(communityId, orderId) }).set(patch as never);
}

ponder.on("Marketplace:OrderFulfilled", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  await setStatus(context, resolved.communityId, BigInt(event.args.orderId), {
    status: "fulfilled",
    deliveredBy: String(event.args.deliveredBy).toLowerCase(),
    fulfilledAt: toDate(BigInt(event.args.fulfilledAt)),
  });
});

// A buyer claim holds the order until the claim closes (CommerceDisputes).
ponder.on("Marketplace:OrderHeld", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  await setStatus(context, resolved.communityId, BigInt(event.args.orderId), { status: "disputed" });
});

ponder.on("Marketplace:OrderSettled", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  await setStatus(context, resolved.communityId, BigInt(event.args.orderId), { status: "settled", settledAt: toDate(BigInt(event.block.timestamp)) });
});

ponder.on("Marketplace:OrderRefunded", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  await setStatus(context, resolved.communityId, BigInt(event.args.orderId), { status: "refunded", settledAt: toDate(BigInt(event.block.timestamp)) });
});

ponder.on("Marketplace:OrderCancelled", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  await setStatus(context, resolved.communityId, BigInt(event.args.orderId), {
    status: "cancelled",
    refundAmount: BigInt(event.args.refundAmount),
    routedAmount: BigInt(event.args.routedAmount),
    settledAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.get("/communities/:communityId/marketplace/orders", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const account = c.req.query("account")?.toLowerCase();
  const all = await c.db.select().from(marketplaceOrders).where(eq(marketplaceOrders.communityId, communityId)).orderBy(desc(marketplaceOrders.createdAt));
  const mine = account ? all.filter((o) => o.buyer === account) : all;
  const summary = summarizeOrders(all.map((o) => ({ status: o.status as OrderStatus, amount: o.amount, refundAmount: o.refundAmount, routedAmount: o.routedAmount })));
  return c.json(serialize({ communityId, summary, orders: mine.slice(offset, offset + limit) }));
});
