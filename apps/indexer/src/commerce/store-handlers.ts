import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";
import { parseAbi } from "viem";

import { storeOffers } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";

const offerKey = (communityId: number, offerId: bigint) => `${communityId}:${offerId}`;

const catalogAbi = parseAbi([
  "struct Offer { uint256 offerId; uint256 communityId; uint8 stockType; bool active; address provider; uint256 productId; uint256 basePrice; uint256 stock; uint256 projectId; address currency; bytes32 deliveryRole; string metadataURI; }",
  "function getOffer(uint256 offerId) view returns (Offer)",
]);

ponder.on("StoreCatalog:OfferCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "StoreCatalog");
  if (!resolved) return;
  const offerId = BigInt(event.args.offerId);
  // OfferCreated carries no price, project or currency; read them from the catalog. A failed read is not
  // swallowed, so Ponder retries.
  const offer = (await context.client.readContract({
    abi: catalogAbi,
    address: String(event.log.address),
    functionName: "getOffer",
    args: [offerId],
  })) as { basePrice: bigint; projectId: bigint; currency: string };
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
      projectId: BigInt(offer.projectId),
      currency: String(offer.currency).toLowerCase(),
      active: true,
      basePrice: BigInt(offer.basePrice),
      createdAtBlock: BigInt(event.block.number),
      updatedAt: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
});

ponder.on("StoreCatalog:OfferUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "StoreCatalog");
  if (!resolved) return;
  // `updateOffer` keeps the current price when it receives 0, but still emits that 0.
  const basePrice = BigInt(event.args.basePrice);
  await context.db.update(storeOffers, { id: offerKey(resolved.communityId, BigInt(event.args.offerId)) }).set({
    active: Boolean(event.args.active),
    ...(basePrice > 0n ? { basePrice } : {}),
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
