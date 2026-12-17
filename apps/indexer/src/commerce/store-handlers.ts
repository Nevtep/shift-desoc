import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { storeOffers } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";

const offerKey = (communityId: number, offerId: bigint) => `${communityId}:${offerId}`;

ponder.on("StoreCatalog:OfferCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "StoreCatalog");
  if (!resolved) return;
  const offerId = BigInt(event.args.offerId);
  await context.db
    .insert(storeOffers)
    .values({
      id: offerKey(resolved.communityId, offerId),
      communityId: resolved.communityId,
      offerId,
      deliveryRole: String(event.args.deliveryRole).toLowerCase(),
      stockType: Number(event.args.stockType),
      provider: String(event.args.provider).toLowerCase(),
      productId: BigInt(event.args.productId),
      active: true,
      createdAtBlock: BigInt(event.block.number),
      updatedAt: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
});

ponder.on("StoreCatalog:OfferUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "StoreCatalog");
  if (!resolved) return;
  await context.db.update(storeOffers, { id: offerKey(resolved.communityId, BigInt(event.args.offerId)) }).set({
    active: Boolean(event.args.active),
    basePrice: BigInt(event.args.basePrice),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.on("StoreCatalog:StockUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "StoreCatalog");
  if (!resolved) return;
  await context.db.update(storeOffers, { id: offerKey(resolved.communityId, BigInt(event.args.offerId)) }).set({
    stock: BigInt(event.args.stock),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.on("StoreCatalog:RefundPolicyUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "StoreCatalog");
  if (!resolved) return;
  await context.db.update(storeOffers, { id: offerKey(resolved.communityId, BigInt(event.args.offerId)) }).set({
    refundBps: Number(event.args.refundBps),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.get("/communities/:communityId/store/offers", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const onlyActive = c.req.query("active") === "true";
  const where = onlyActive
    ? and(eq(storeOffers.communityId, communityId), eq(storeOffers.active, true))
    : eq(storeOffers.communityId, communityId);
  const rows = await c.db.select().from(storeOffers).where(where).orderBy(desc(storeOffers.createdAtBlock)).limit(limit).offset(offset);
  return c.json(serialize({ communityId, offers: rows }));
});
