import { desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { commerceDisputes } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { disputeOutcomeLabel, disputeTypeLabel, summarizeDisputes, type DisputeOutcome, type DisputeStatus } from "./disputes";

const key = (communityId: number, disputeId: bigint) => `${communityId}:${disputeId}`;

ponder.on("CommerceDisputes:DisputeOpened", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  const disputeId = BigInt(event.args.disputeId);
  await context.db
    .insert(commerceDisputes)
    .values({
      id: key(resolved.communityId, disputeId),
      communityId: resolved.communityId,
      disputeId,
      disputeType: disputeTypeLabel(Number(event.args.disputeType)),
      relatedId: BigInt(event.args.relatedId),
      buyer: String(event.args.buyer).toLowerCase(),
      seller: String(event.args.seller).toLowerCase(),
      amount: BigInt(event.args.amount),
      status: "open",
      outcome: "none",
      refundVotes: 0,
      payoutVotes: 0,
      openedAt: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
});

ponder.on("CommerceDisputes:DisputeJurorsAssigned", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  await context.db.update(commerceDisputes, { id: key(resolved.communityId, BigInt(event.args.disputeId)) }).set({
    jurors: (event.args.jurors as readonly string[]).map((j) => j.toLowerCase()).join(","),
    juryDeadline: BigInt(event.args.deadline),
  });
});

ponder.on("CommerceDisputes:DisputeVoteCast", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  const id = key(resolved.communityId, BigInt(event.args.disputeId));
  const row = await context.db.find(commerceDisputes, { id });
  if (!row) return;
  const outcome = disputeOutcomeLabel(Number(event.args.outcome));
  await context.db.update(commerceDisputes, { id }).set({
    refundVotes: row.refundVotes + (outcome === "refund_buyer" ? 1 : 0),
    payoutVotes: row.payoutVotes + (outcome === "pay_seller" ? 1 : 0),
  });
});

ponder.on("CommerceDisputes:DisputeResolved", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  await context.db.update(commerceDisputes, { id: key(resolved.communityId, BigInt(event.args.disputeId)) }).set({
    status: "resolved",
    outcome: disputeOutcomeLabel(Number(event.args.outcome)),
    resolvedAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.on("CommerceDisputes:DisputeCancelled", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  await context.db.update(commerceDisputes, { id: key(resolved.communityId, BigInt(event.args.disputeId)) }).set({
    status: "cancelled",
    resolvedAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.get("/communities/:communityId/disputes", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const all = await c.db.select().from(commerceDisputes).where(eq(commerceDisputes.communityId, communityId)).orderBy(desc(commerceDisputes.disputeId));
  const summary = summarizeDisputes(all.map((d) => ({ status: d.status as DisputeStatus, outcome: d.outcome as DisputeOutcome })));
  return c.json(serialize({ communityId, summary, disputes: all.slice(offset, offset + limit) }));
});
