import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { orderClaims } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";

const claimKey = (communityId: number, orderId: bigint) => `${communityId}:${orderId}`;

ponder.on("CommerceDisputes:OrderClaimed", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  const at = toDate(BigInt(event.block.timestamp));
  const values = {
    buyer: String(event.args.buyer).toLowerCase(),
    amount: BigInt(event.args.amount),
    evidenceUri: String(event.args.evidenceURI),
    status: "open",
    offer: null,
    representative: null,
    answerBy: BigInt(event.args.answerBy),
    closedHow: null,
    closedRefund: null,
    closedBy: null,
    updatedAt: at,
  };
  await context.db
    .insert(orderClaims)
    .values({ id: claimKey(resolved.communityId, BigInt(event.args.orderId)), communityId: resolved.communityId, orderId: BigInt(event.args.orderId), openedAt: at, ...values })
    .onConflictDoUpdate(values);
});

ponder.on("CommerceDisputes:OrderClaimOffered", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  await context.db.update(orderClaims, { id: claimKey(resolved.communityId, BigInt(event.args.orderId)) }).set({
    status: "offered",
    offer: BigInt(event.args.offer),
    representative: String(event.args.responder).toLowerCase(),
    answerBy: BigInt(event.args.answerBy),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  });
});

// Governance cancelled the jury case: the claim is open again with a fresh deadline.
ponder.on("CommerceDisputes:OrderDisputeCancelled", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  // A counteroffer survives the cancellation, so it is the buyer's turn again.
  await context.db.update(orderClaims, { id: claimKey(resolved.communityId, BigInt(event.args.orderId)) }).set((claim: { offer: bigint | null }) => ({
    status: claim.offer ? "offered" : "open",
    answerBy: BigInt(event.args.answerBy),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  }));
});

ponder.on("CommerceDisputes:OrderClaimClosed", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  await context.db.update(orderClaims, { id: claimKey(resolved.communityId, BigInt(event.args.orderId)) }).set({
    status: "closed",
    closedHow: Number(event.args.how),
    closedRefund: BigInt(event.args.refundAmount),
    closedBy: String(event.args.by).toLowerCase(),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.get("/communities/:communityId/claims", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const status = c.req.query("status");
  const buyer = c.req.query("buyer")?.toLowerCase();
  const filters = [eq(orderClaims.communityId, communityId)];
  if (status) filters.push(eq(orderClaims.status, status));
  if (buyer) filters.push(eq(orderClaims.buyer, buyer));
  const rows = await c.db.select().from(orderClaims).where(and(...filters)).orderBy(desc(orderClaims.updatedAt)).limit(limit).offset(offset);
  return c.json(serialize({ communityId, claims: rows }));
});
