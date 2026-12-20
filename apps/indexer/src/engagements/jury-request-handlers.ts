import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { juryRequests } from "../../ponder.schema";
import { getEventMeta, resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize } from "../economy/api-utils";
import { juryStatuses, projectJuryRequested, projectNumberReceived, toJuryRequest } from "./jury-requests";
import { buildEngagementProjectionId } from "./projection";

// Juries drawn with a random number (SHI-348). The assignment and the resolution are recorded by the Engagements
// handlers in index.ts.

ponder.on("Engagements:JuryRequested", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Engagements");
  if (!resolved) return;
  const meta = getEventMeta(event);
  const engagementId = Number(event.args.engagementId);
  await projectJuryRequested(context.db, {
    communityId: resolved.communityId,
    engagementsAddress: meta.emitterAddress,
    engagementKey: buildEngagementProjectionId(resolved.communityId, engagementId),
    engagementId,
    appealId: Number(event.args.appealId) || null,
    randomness: String(event.args.randomness).toLowerCase(),
    requestId: BigInt(event.args.requestId),
    price: BigInt(event.args.price),
    requestedAt: meta.timestamp,
    requestedAtBlock: meta.blockNumber,
    requestTxHash: meta.txHash,
  });
});

// `AssignmentFailed` is not indexed: a number whose jury did not come says the same.
ponder.on("JuryRandomness:NumberReceived", async ({ event, context }) => {
  const meta = getEventMeta(event);
  await projectNumberReceived(context.db, {
    randomness: meta.emitterAddress,
    requestId: BigInt(event.args.requestId),
    selectionId: BigInt(event.args.selectionId),
    at: meta.timestamp,
  });
});

// `?status=NUMBER_RECEIVED` is what anyone can finish with `finishAssignment(requestId)` on `randomness`.
ponder.get("/communities/:communityId/jury-requests", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const status = c.req.query("status")?.toUpperCase();
  if (status && !juryStatuses.some((known) => known === status)) return c.json({ error: "invalid status" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const rows = await c.db
    .select()
    .from(juryRequests)
    .where(status ? and(eq(juryRequests.communityId, communityId), eq(juryRequests.status, status)) : eq(juryRequests.communityId, communityId))
    .orderBy(desc(juryRequests.requestedAtBlock), desc(juryRequests.id))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, items: rows.map(toJuryRequest), nextOffset: offset + rows.length }));
});
