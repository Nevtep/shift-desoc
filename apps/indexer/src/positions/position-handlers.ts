import { and, desc, eq, max } from "@ponder/core";
import { ponder } from "@/generated";

import { positionApplications, positionTypes, positions } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { deriveEngagementReadiness, fetchChainHeadBlock, fetchIndexedBlock } from "../engagements/readiness";
import {
  projectPositionAppointed,
  projectPositionApplied,
  projectPositionApplicationClosed,
  projectPositionAssigned,
  projectPositionClosed,
  projectPositionTypeDefined,
} from "./projection";

const meta = (event: any) => ({
  blockNumber: BigInt(event.block.number),
  txHash: String(event.transaction.hash),
  occurredAt: toDate(BigInt(event.block.timestamp)),
});

ponder.on("PositionManager:PositionTypeDefined", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "PositionManager");
  if (!resolved) return;
  await projectPositionTypeDefined(context.db, {
    communityId: resolved.communityId,
    roleTypeId: String(event.args.roleTypeId),
    points: Number(event.args.points),
    active: Boolean(event.args.active),
    membershipGrant: BigInt(event.args.membershipGrant),
    ...meta(event),
  });
});

ponder.on("PositionManager:PositionApplied", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "PositionManager");
  if (!resolved) return;
  await projectPositionApplied(context.db, {
    communityId: resolved.communityId,
    appId: BigInt(event.args.appId),
    applicant: String(event.args.applicant),
    roleTypeId: String(event.args.roleTypeId),
    ...meta(event),
  });
});

ponder.on("PositionManager:PositionAssigned", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "PositionManager");
  if (!resolved) return;
  await projectPositionAssigned(context.db, {
    communityId: resolved.communityId,
    appId: BigInt(event.args.appId),
    applicant: String(event.args.applicant),
    positionTokenId: BigInt(event.args.positionTokenId),
    ...meta(event),
  });
});

ponder.on("PositionManager:PositionAppointed", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "PositionManager");
  if (!resolved) return;
  await projectPositionAppointed(context.db, {
    communityId: resolved.communityId,
    holder: String(event.args.holder),
    roleTypeId: String(event.args.roleTypeId),
    positionTokenId: BigInt(event.args.positionTokenId),
    ...meta(event),
  });
});

ponder.on("PositionManager:PositionClosed", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "PositionManager");
  if (!resolved) return;
  await projectPositionClosed(context.db, {
    communityId: resolved.communityId,
    positionTokenId: BigInt(event.args.positionTokenId),
    outcome: Number(event.args.outcome),
    endedAt: BigInt(event.args.endedAt),
    roleTokenId: BigInt(event.args.roleTokenId),
    ...meta(event),
  });
});

ponder.on("PositionManager:PositionRejected", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "PositionManager");
  if (!resolved) return;
  await projectPositionApplicationClosed(context.db, { communityId: resolved.communityId, appId: BigInt(event.args.appId), outcome: "rejected", ...meta(event) });
});

ponder.on("PositionManager:PositionWithdrawn", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "PositionManager");
  if (!resolved) return;
  await projectPositionApplicationClosed(context.db, { communityId: resolved.communityId, appId: BigInt(event.args.appId), outcome: "withdrawn", ...meta(event) });
});

ponder.get("/communities/:communityId/positions", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const holder = c.req.query("holder")?.toLowerCase();
  const status = c.req.query("status");
  if (holder && !/^0x[0-9a-f]{40}$/.test(holder)) return c.json({ error: "invalid holder" }, 400);
  if (status && !["assigned", "closed"].includes(status)) return c.json({ error: "invalid status" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const conditions = [eq(positions.communityId, communityId)];
  if (holder) conditions.push(eq(positions.holder, holder));
  if (status) conditions.push(eq(positions.status, status));
  const rows = await c.db.select().from(positions).where(and(...conditions)).orderBy(desc(positions.updatedAtBlock)).limit(limit).offset(offset);
  return c.json(serialize({ communityId, items: rows, nextOffset: offset + rows.length }));
});

ponder.get("/communities/:communityId/position-types", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const rows = await c.db.select().from(positionTypes).where(eq(positionTypes.communityId, communityId)).orderBy(desc(positionTypes.updatedAtBlock));
  return c.json(serialize({ communityId, items: rows }));
});

ponder.get("/communities/:communityId/position-applications", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const status = c.req.query("status") ?? "pending";
  if (!["pending", "approved", "rejected", "withdrawn"].includes(status)) return c.json({ error: "invalid status" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const rows = await c.db
    .select()
    .from(positionApplications)
    .where(and(eq(positionApplications.communityId, communityId), eq(positionApplications.status, status)))
    .orderBy(desc(positionApplications.updatedAtBlock))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, status, items: rows, nextOffset: offset + rows.length }));
});

ponder.get("/communities/:communityId/positions/readiness", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const network = process.env.PONDER_NETWORK === "base" ? "base" : "base_sepolia";
  const rpcUrl =
    network === "base"
      ? (process.env.RPC_BASE ?? "https://mainnet.base.org")
      : (process.env.RPC_BASE_SEPOLIA ?? "https://sepolia.base.org");
  const [activity, indexedBlock, chainHeadBlock] = await Promise.all([
    c.db.select({ at: max(positions.assignedAt) }).from(positions).where(eq(positions.communityId, communityId)),
    fetchIndexedBlock(new URL("/status", c.req.url).toString(), network),
    fetchChainHeadBlock(rpcUrl),
  ]);
  const latestActivityAt = activity[0]?.at instanceof Date ? activity[0].at : null;
  return c.json(deriveEngagementReadiness({ indexedBlock, chainHeadBlock, latestActivityAt }));
});
