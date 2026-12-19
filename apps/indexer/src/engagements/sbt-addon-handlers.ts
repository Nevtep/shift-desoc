import { desc, eq } from "@ponder/core";
import { ponder } from "@/generated";
import { toFunctionSelector } from "viem";

import { sbtAddonFailures, sbtAddons } from "../../ponder.schema";
import { getEventMeta, resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { findRow } from "../store/find-row";

const TOKEN_ENDED = toFunctionSelector("onTokenEnded(uint256,address)");

/** Add-ons of the community's ValuableActionSBT (SHI-329): who is told about its SBTs and which notices failed. */
const addonKey = (communityId: number, addon: unknown) => {
  const address = String(addon).toLowerCase();
  return { id: `${communityId}:${address}`, communityId, addon: address };
};

const setActive = async (event: any, context: any, active: boolean) => {
  const resolved = await resolveOrAlert(context, event, "ValuableActionSBT");
  if (!resolved) return;
  const values = { active, updatedAt: toDate(BigInt(event.block.timestamp)) };
  await context.db
    .insert(sbtAddons)
    .values({ ...addonKey(resolved.communityId, event.args.addon), failedCalls: 0, ...values })
    .onConflictDoUpdate(values);
};

ponder.on("ValuableActionSBT:AddonAdded", ({ event, context }) => setActive(event, context, true));
ponder.on("ValuableActionSBT:AddonRemoved", ({ event, context }) => setActive(event, context, false));

ponder.on("ValuableActionSBT:AddonCallFailed", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ValuableActionSBT");
  if (!resolved) return;
  const key = addonKey(resolved.communityId, event.args.addon);
  const row = await findRow(context.db, sbtAddons, key.id);
  const { txHash, blockNumber, logIndex, timestamp } = getEventMeta(event);
  const values = { failedCalls: (row?.failedCalls ?? 0) + 1, updatedAt: timestamp };
  await context.db.insert(sbtAddons).values({ ...key, active: true, ...values }).onConflictDoUpdate(values);
  await context.db.insert(sbtAddonFailures).values({
    ...key,
    id: `${txHash}:${logIndex}`,
    tokenId: String(event.args.tokenId),
    notice: event.args.notice === TOKEN_ENDED ? "ended" : "issued",
    txHash,
    blockNumber,
    logIndex,
    failedAt: timestamp,
  });
});

ponder.get("/communities/:communityId/addons", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const items = await c.db.select().from(sbtAddons).where(eq(sbtAddons.communityId, communityId));
  return c.json(serialize({ communityId, items }));
});

ponder.get("/communities/:communityId/addon-failures", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const items = await c.db
    .select()
    .from(sbtAddonFailures)
    .where(eq(sbtAddonFailures.communityId, communityId))
    .orderBy(desc(sbtAddonFailures.blockNumber), desc(sbtAddonFailures.logIndex))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, items }));
});
