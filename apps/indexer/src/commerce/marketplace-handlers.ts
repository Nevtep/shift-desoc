import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { marketplaceOffers, marketplaceOrders } from "../../ponder.schema";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { summarizeOrders, type OrderStatus } from "./marketplace";

const offerKey = (communityId: number, offerId: bigint) => `${communityId}:${offerId}`;
const orderKey = (communityId: number, orderId: bigint) => `${communityId}:${orderId}`;

ponder.on("Marketplace:OfferCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  const offerId = BigInt(event.args.offerId);
  await context.db
    .insert(marketplaceOffers)
    .values({
      id: offerKey(resolved.communityId, offerId),
      communityId: resolved.communityId,
      offerId,
      seller: String(event.args.seller).toLowerCase(),
      kind: Number(event.args.kind),
      productContract: String(event.args.productContract).toLowerCase(),
      productId: BigInt(event.args.productId),
      active: true,
      createdAtBlock: BigInt(event.block.number),
      updatedAt: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
});

ponder.on("Marketplace:OfferUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  const price = BigInt(event.args.basePrice);
  await context.db.update(marketplaceOffers, { id: offerKey(resolved.communityId, BigInt(event.args.offerId)) }).set({
    active: Boolean(event.args.active),
    ...(price > 0n ? { basePrice: price } : {}),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.on("Marketplace:OrderCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  const offerId = BigInt(event.args.offerId);
  const offer = await context.db.find(marketplaceOffers, { id: offerKey(resolved.communityId, offerId) });
  const orderId = BigInt(event.args.orderId);
  await context.db
    .insert(marketplaceOrders)
    .values({
      id: orderKey(resolved.communityId, orderId),
      communityId: resolved.communityId,
      orderId,
      offerId,
      buyer: String(event.args.buyer).toLowerCase(),
      seller: offer?.seller ?? "",
      paymentToken: String(event.args.paymentToken).toLowerCase(),
      amount: BigInt(event.args.amount),
      status: "escrowed",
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
  await setStatus(context, resolved.communityId, BigInt(event.args.orderId), { status: "fulfilled", fulfilledAt: toDate(BigInt(event.args.fulfilledAt)) });
});

ponder.on("Marketplace:OrderDisputeOpened", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  await setStatus(context, resolved.communityId, BigInt(event.args.orderId), { status: "disputed", disputeId: BigInt(event.args.disputeId) });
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
    sellerAmount: BigInt(event.args.sellerAmount),
    settledAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.get("/communities/:communityId/marketplace/offers", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const seller = c.req.query("seller")?.toLowerCase();
  const where = seller
    ? and(eq(marketplaceOffers.communityId, communityId), eq(marketplaceOffers.seller, seller))
    : eq(marketplaceOffers.communityId, communityId);
  const rows = await c.db.select().from(marketplaceOffers).where(where).orderBy(desc(marketplaceOffers.createdAtBlock)).limit(limit).offset(offset);
  return c.json(serialize({ communityId, offers: rows }));
});

ponder.get("/communities/:communityId/marketplace/orders", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const account = c.req.query("account")?.toLowerCase();
  const all = await c.db.select().from(marketplaceOrders).where(eq(marketplaceOrders.communityId, communityId)).orderBy(desc(marketplaceOrders.createdAt));
  const mine = account ? all.filter((o) => o.buyer === account || o.seller === account) : all;
  const summary = summarizeOrders(all.map((o) => ({ status: o.status as OrderStatus, amount: o.amount, refundAmount: o.refundAmount, sellerAmount: o.sellerAmount })));
  return c.json(serialize({ communityId, summary, orders: mine.slice(offset, offset + limit) }));
});
