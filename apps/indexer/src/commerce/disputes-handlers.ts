import { and, asc, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { commerceDisputes, disputeArbitrations, disputeEvidence, orderClaims } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import {
  buildArbitrationKey,
  buildEvidenceId,
  disputeOutcomeLabel,
  disputeTypeLabel,
  summarizeDisputes,
  type DisputeOutcome,
  type DisputeStatus,
} from "./disputes";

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
      openedAt: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
  // A dispute is how a store claim reaches the jury (`relatedId` is the order); no claim event says so.
  const claimId = key(resolved.communityId, BigInt(event.args.relatedId));
  if (await context.db.find(orderClaims, { id: claimId })) {
    await context.db.update(orderClaims, { id: claimId }).set({ status: "at_jury", updatedAt: toDate(BigInt(event.block.timestamp)) });
  }
});

// ERC-792: the arbitrator took the case. `_externalDisputeID` is our dispute id (SHI-295).
ponder.on("CommerceDisputes:DisputeRequest", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  const disputeId = BigInt(event.args._externalDisputeID);
  const arbitratorDisputeId = BigInt(event.args._arbitratorDisputeID);
  const arbitrator = String(event.args._arbitrator).toLowerCase();
  await context.db
    .insert(disputeArbitrations)
    .values({ id: buildArbitrationKey(resolved.communityId, arbitrator, arbitratorDisputeId), communityId: resolved.communityId, disputeId, arbitrator })
    .onConflictDoNothing();
  await context.db.update(commerceDisputes, { id: key(resolved.communityId, disputeId) }).set({
    status: "awaiting_ruling",
    arbitrator,
    arbitratorDisputeId,
    templateId: BigInt(event.args._templateId),
  });
});

// ERC-792: the arbitrator ruled. The economic outcome arrives with DisputeResolved right after (callback), so
// only the raw ruling (a uint256, kept exact) is stored here and the status stays awaiting_ruling until then.
ponder.on("CommerceDisputes:Ruling", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  const link = await context.db.find(disputeArbitrations, { id: buildArbitrationKey(resolved.communityId, String(event.args._arbitrator), BigInt(event.args._disputeID)) });
  if (!link) return;
  await context.db.update(commerceDisputes, { id: key(resolved.communityId, link.disputeId) }).set({ ruling: BigInt(event.args._ruling) });
});

// ERC-1497: evidence is append-only; the group id is the dispute id.
ponder.on("CommerceDisputes:Evidence", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  await context.db
    .insert(disputeEvidence)
    .values({
      id: buildEvidenceId(String(event.transaction.hash), Number(event.log.logIndex)),
      communityId: resolved.communityId,
      kind: "evidence",
      evidenceGroupId: BigInt(event.args._evidenceGroupID),
      party: String(event.args._party).toLowerCase(),
      uri: String(event.args._evidence),
      txHash: String(event.transaction.hash),
      at: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
});

ponder.on("CommerceDisputes:MetaEvidence", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommerceDisputes");
  if (!resolved) return;
  await context.db
    .insert(disputeEvidence)
    .values({
      id: buildEvidenceId(String(event.transaction.hash), Number(event.log.logIndex)),
      communityId: resolved.communityId,
      kind: "meta_evidence",
      evidenceGroupId: BigInt(event.args._metaEvidenceID),
      party: null,
      uri: String(event.args._evidence),
      txHash: String(event.transaction.hash),
      at: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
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

/**
 * The commerce jury was removed with the ERC-792 move (SHI-320 S7). The columns are gone, but the list keeps these
 * keys with neutral values so a consumer that still reads them renders "no jurors, 0 votes" instead of crashing.
 */
const LEGACY_JURY_FIELDS = { jurors: null, juryDeadline: null, refundVotes: 0, payoutVotes: 0 } as const;

ponder.get("/communities/:communityId/disputes", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  // The summary needs every dispute's status and outcome (two narrow columns); the list itself is paged in SQL.
  const [statuses, page] = await Promise.all([
    c.db.select({ status: commerceDisputes.status, outcome: commerceDisputes.outcome }).from(commerceDisputes).where(eq(commerceDisputes.communityId, communityId)),
    c.db.select().from(commerceDisputes).where(eq(commerceDisputes.communityId, communityId)).orderBy(desc(commerceDisputes.disputeId)).limit(limit).offset(offset),
  ]);
  const summary = summarizeDisputes(statuses.map((d) => ({ status: d.status as DisputeStatus, outcome: d.outcome as DisputeOutcome })));
  return c.json(serialize({ communityId, summary, disputes: page.map((d) => ({ ...LEGACY_JURY_FIELDS, ...d })) }));
});

ponder.get("/communities/:communityId/disputes/:disputeId/evidence", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  const disputeId = Number(c.req.param("disputeId"));
  if (!communityId || !Number.isInteger(disputeId) || disputeId < 0) return c.json({ error: "invalid identifiers" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const rows = await c.db
    .select()
    .from(disputeEvidence)
    .where(and(eq(disputeEvidence.communityId, communityId), eq(disputeEvidence.evidenceGroupId, BigInt(disputeId)), eq(disputeEvidence.kind, "evidence")))
    .orderBy(asc(disputeEvidence.at), asc(disputeEvidence.id))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, disputeId, evidence: rows, nextOffset: offset + rows.length }));
});
