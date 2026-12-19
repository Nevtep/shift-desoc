import { desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { revenueConfig, revenueEvents, revenueTokens } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "./api-utils";
import { recordTreasuryInflow } from "./safe-inflows";
import { summarizeRevenue, type RevenueEventKind, type RevenueEventRow } from "./revenue";

const record = async (context: any, event: any, kind: RevenueEventKind, extra?: bigint) => {
  const resolved = await resolveOrAlert(context, event, "RevenueRouter");
  if (!resolved) return null;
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
  return resolved;
};

ponder.on("RevenueRouter:RevenueDistributed", ({ event, context }) => record(context, event, "distributed"));
ponder.on("RevenueRouter:TreasuryAllocated", ({ event, context }) => record(context, event, "treasury"));
// `withdrawTreasury` emits this instead of `TreasuryAllocated` (SHI-281 T4), so a pull never counts as revenue.
ponder.on("RevenueRouter:TreasuryWithdrawn", async ({ event, context }) => {
  const resolved = await record(context, event, "withdrawn");
  if (!resolved) return;
  // The share lands in the community Safe (owner decision D3): show it as a treasury inflow too.
  await recordTreasuryInflow(context, event, {
    communityId: resolved.communityId,
    kind: "revenue_share",
    token: String(event.args.token),
    amount: BigInt(event.args.amount),
    from: String(event.log.address),
    to: String(event.args.to),
  });
});
ponder.on("RevenueRouter:PositionsAllocated", ({ event, context }) =>
  record(context, event, "positions", BigInt(event.args.indexAfter))
);
ponder.on("RevenueRouter:CohortsAllocated", ({ event, context }) => record(context, event, "cohorts"));
// A sale of a project's offer (SHI-333): `amount` is the whole sale, `extra` the project id. It explains which project
// cohorts collected from it; the split itself is in the other allocation events of the same transaction.
ponder.on("RevenueRouter:ProjectRevenueRouted", ({ event, context }) =>
  record(context, event, "project", BigInt(event.args.projectId))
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
  // Totals need every event's kind/token/amount/tx (the orphan reclassification is tx-scoped): four narrow columns. The
  // list the page shows is cut in SQL, newest first with the id as a stable tie-break inside a block.
  const [all, events, tokens, config] = await Promise.all([
    c.db
      .select({ kind: revenueEvents.kind, token: revenueEvents.token, amount: revenueEvents.amount, txHash: revenueEvents.txHash })
      .from(revenueEvents)
      .where(eq(revenueEvents.communityId, communityId)),
    c.db.select().from(revenueEvents).where(eq(revenueEvents.communityId, communityId)).orderBy(desc(revenueEvents.blockNumber), desc(revenueEvents.id)).limit(limit).offset(offset),
    c.db.select().from(revenueTokens).where(eq(revenueTokens.communityId, communityId)),
    c.db.select().from(revenueConfig).where(eq(revenueConfig.communityId, communityId)).limit(1),
  ]);
  const totals = summarizeRevenue(all as RevenueEventRow[]);
  return c.json(
    serialize({
      communityId,
      treasury: config[0]?.treasury ?? null,
      tokens,
      totals,
      events,
      nextOffset: offset + events.length,
    })
  );
});
