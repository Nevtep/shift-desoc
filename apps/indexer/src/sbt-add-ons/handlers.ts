import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { sbtAddOnFailures, sbtAddOns } from "../../ponder.schema";
import { getEventMeta, resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize } from "../economy/api-utils";
import { projectAddOnAdded, projectAddOnFailed, projectAddOnRemoved } from "./projection";

const metaOf = (event: any) => {
  const m = getEventMeta(event);
  return { txHash: m.txHash, blockNumber: m.blockNumber, occurredAt: m.timestamp, logIndex: m.logIndex };
};

ponder.on("ValuableActionSBT:AddOnAdded", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ValuableActionSBT");
  if (!resolved) return;
  await projectAddOnAdded(context.db, { communityId: resolved.communityId, addOn: String(event.args.addOn), ...metaOf(event) });
});

ponder.on("ValuableActionSBT:AddOnRemoved", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ValuableActionSBT");
  if (!resolved) return;
  await projectAddOnRemoved(context.db, { communityId: resolved.communityId, addOn: String(event.args.addOn), ...metaOf(event) });
});

ponder.on("ValuableActionSBT:AddOnFailed", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ValuableActionSBT");
  if (!resolved) return;
  await projectAddOnFailed(context.db, {
    communityId: resolved.communityId,
    addOn: String(event.args.addOn),
    tokenId: Number(event.args.tokenId),
    ended: Boolean(event.args.ended),
    ...metaOf(event),
  });
});

ponder.get("/communities/:communityId/sbt-add-ons", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const active = c.req.query("active");
  const conditions = [eq(sbtAddOns.communityId, communityId)];
  if (active === "true") conditions.push(eq(sbtAddOns.active, true));
  const rows = await c.db.select().from(sbtAddOns).where(and(...conditions)).orderBy(desc(sbtAddOns.updatedAtBlock));
  return c.json(serialize({ communityId, items: rows }));
});

ponder.get("/communities/:communityId/sbt-add-on-failures", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const rows = await c.db
    .select()
    .from(sbtAddOnFailures)
    .where(eq(sbtAddOnFailures.communityId, communityId))
    .orderBy(desc(sbtAddOnFailures.blockNumber))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, items: rows, nextOffset: offset + rows.length }));
});
