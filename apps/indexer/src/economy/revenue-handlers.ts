import { desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { revenueConfig, revenueEvents, revenueTokens } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "./api-utils";
import { summarizeRevenue, type RevenueEventKind, type RevenueEventRow } from "./revenue";

const record = async (context: any, event: any, kind: RevenueEventKind, extra?: bigint) => {
  const resolved = await resolveOrAlert(context, event, "RevenueRouter");
  if (!resolved) return;
  await context.db
    .insert(revenueEvents)
    .values({
      id: `${event.transaction.hash}:${event.log.logIndex}`,
      communityId: resolved.communityId,
      kind,
      token: String(event.args.token).toLowerCase(),
      amount: BigInt(event.args.amount),
      extra: extra ?? null,
      txHash: String(event.transaction.hash),
      blockNumber: BigInt(event.block.number),
      at: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
};

ponder.on("RevenueRouter:RevenueDistributed", ({ event, context }) => record(context, event, "distributed"));
ponder.on("RevenueRouter:TreasuryAllocated", ({ event, context }) => record(context, event, "treasury"));
ponder.on("RevenueRouter:PositionsAllocated", ({ event, context }) =>
  record(context, event, "positions", BigInt(event.args.indexAfter))
);
ponder.on("RevenueRouter:CohortsAllocated", ({ event, context }) => record(context, event, "cohorts"));
ponder.on("RevenueRouter:SpilloverAllocated", ({ event, context }) =>
  record(context, event, "spillover", BigInt(event.args.target))
);

ponder.on("RevenueRouter:TokenSupportUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "RevenueRouter");
  if (!resolved) return;
  const token = String(event.args.token).toLowerCase();
  const at = toDate(BigInt(event.block.timestamp));
  await context.db
    .insert(revenueTokens)
    .values({ id: `${resolved.communityId}:${token}`, communityId: resolved.communityId, token, supported: Boolean(event.args.supported), updatedAt: at })
    .onConflictDoUpdate({ supported: Boolean(event.args.supported), updatedAt: at });
});

ponder.on("RevenueRouter:CommunityTreasuryUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "RevenueRouter");
  if (!resolved) return;
  const treasury = String(event.args.newTreasury).toLowerCase();
  const at = toDate(BigInt(event.block.timestamp));
  await context.db
    .insert(revenueConfig)
    .values({ communityId: resolved.communityId, treasury, updatedAt: at })
    .onConflictDoUpdate({ treasury, updatedAt: at });
});

ponder.get("/communities/:communityId/revenue", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const [events, tokens, config] = await Promise.all([
    c.db.select().from(revenueEvents).where(eq(revenueEvents.communityId, communityId)).orderBy(desc(revenueEvents.blockNumber)),
    c.db.select().from(revenueTokens).where(eq(revenueTokens.communityId, communityId)),
    c.db.select().from(revenueConfig).where(eq(revenueConfig.communityId, communityId)).limit(1),
  ]);
  const totals = summarizeRevenue(events as RevenueEventRow[]);
  return c.json(
    serialize({
      communityId,
      treasury: config[0]?.treasury ?? null,
      tokens,
      totals,
      events: events.slice(offset, offset + limit),
      nextOffset: offset + Math.min(limit, Math.max(events.length - offset, 0)),
    })
  );
});
