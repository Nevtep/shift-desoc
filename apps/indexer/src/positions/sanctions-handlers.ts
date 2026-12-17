import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { positionSuspensions, sbtRequirements } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";

const suspensionKey = (communityId: number, positionTokenId: bigint) => `${communityId}:${positionTokenId}`;

ponder.on("PositionSanctions:PositionSuspended", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "PositionSanctions");
  if (!resolved) return;
  const values = {
    suspended: true,
    by: String(event.args.by).toLowerCase(),
    reason: String(event.args.reason),
    updatedAtBlock: BigInt(event.block.number),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  };
  const positionTokenId = BigInt(event.args.positionTokenId);
  await context.db
    .insert(positionSuspensions)
    .values({ id: suspensionKey(resolved.communityId, positionTokenId), communityId: resolved.communityId, positionTokenId, ...values })
    .onConflictDoUpdate(values);
});

ponder.on("PositionSanctions:SanctionLifted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "PositionSanctions");
  if (!resolved) return;
  await context.db.update(positionSuspensions, { id: suspensionKey(resolved.communityId, BigInt(event.args.positionTokenId)) }).set({
    suspended: false,
    updatedAtBlock: BigInt(event.block.number),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.on("SBTPermissions:RequirementSet", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "SBTPermissions");
  if (!resolved) return;
  const target = String(event.args.target).toLowerCase();
  const selector = String(event.args.selector).toLowerCase();
  const values = {
    kind: Number(event.args.kind),
    requirementId: String(event.args.id).toLowerCase(),
    updatedAtBlock: BigInt(event.block.number),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  };
  await context.db
    .insert(sbtRequirements)
    .values({ id: `${resolved.communityId}:${target}:${selector}`, communityId: resolved.communityId, target, selector, ...values })
    .onConflictDoUpdate(values);
});

ponder.get("/communities/:communityId/sanctions", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const onlySuspended = c.req.query("suspended") === "true";
  const where = onlySuspended
    ? and(eq(positionSuspensions.communityId, communityId), eq(positionSuspensions.suspended, true))
    : eq(positionSuspensions.communityId, communityId);
  const rows = await c.db.select().from(positionSuspensions).where(where).orderBy(desc(positionSuspensions.updatedAtBlock)).limit(limit).offset(offset);
  return c.json(serialize({ communityId, sanctions: rows }));
});

ponder.get("/communities/:communityId/sbt-requirements", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const rows = await c.db.select().from(sbtRequirements).where(eq(sbtRequirements.communityId, communityId)).orderBy(desc(sbtRequirements.updatedAtBlock)).limit(limit).offset(offset);
  return c.json(serialize({ communityId, requirements: rows }));
});
