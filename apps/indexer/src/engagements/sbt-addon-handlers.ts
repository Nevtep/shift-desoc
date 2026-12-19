import { eq } from "@ponder/core";
import { ponder } from "@/generated";

import { sbtAddons } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, serialize, toDate } from "../economy/api-utils";
import { findRow } from "../store/find-row";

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
  const at = toDate(BigInt(event.block.timestamp));
  const values = {
    failedCalls: (row?.failedCalls ?? 0) + 1,
    lastFailedTokenId: String(event.args.tokenId),
    lastFailedNotice: String(event.args.notice),
    lastFailedAt: at,
    updatedAt: at,
  };
  await context.db.insert(sbtAddons).values({ ...key, active: true, ...values }).onConflictDoUpdate(values);
});

ponder.get("/communities/:communityId/addons", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const items = await c.db.select().from(sbtAddons).where(eq(sbtAddons.communityId, communityId));
  return c.json(serialize({ communityId, items }));
});
