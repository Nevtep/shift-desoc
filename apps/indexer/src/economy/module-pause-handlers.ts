import { eq } from "@ponder/core";
import { ponder } from "@/generated";

import { modulePauseState } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, serialize, toDate } from "./api-utils";
import { buildPauseId, reducePause } from "./module-pause";

type PausableContract =
  | "RevenueRouter"
  | "TreasuryAdapter"
  | "CohortRegistry"
  | "InvestmentCohortManager"
  | "Marketplace"
  | "HousingManager"
  | "CommerceDisputes"
  | "StoreCatalog"
  | "WorkOffers";

const record = async (contract: PausableContract, paused: boolean, event: any, context: any) => {
  const resolved = await resolveOrAlert(context, event, contract);
  if (!resolved) return;
  const next = reducePause(null, { paused, account: String(event.args.account), blockNumber: BigInt(event.block.number) });
  const values = { paused: next.paused, by: next.by, updatedAtBlock: next.updatedAtBlock, updatedAt: toDate(BigInt(event.block.timestamp)) };
  await context.db
    .insert(modulePauseState)
    .values({ id: buildPauseId(resolved.communityId, resolved.moduleKey), communityId: resolved.communityId, moduleKey: resolved.moduleKey, ...values })
    .onConflictDoUpdate(values);
};

ponder.on("RevenueRouter:Paused", ({ event, context }) => record("RevenueRouter", true, event, context));
ponder.on("RevenueRouter:Unpaused", ({ event, context }) => record("RevenueRouter", false, event, context));
ponder.on("TreasuryAdapter:Paused", ({ event, context }) => record("TreasuryAdapter", true, event, context));
ponder.on("TreasuryAdapter:Unpaused", ({ event, context }) => record("TreasuryAdapter", false, event, context));
ponder.on("CohortRegistry:Paused", ({ event, context }) => record("CohortRegistry", true, event, context));
ponder.on("CohortRegistry:Unpaused", ({ event, context }) => record("CohortRegistry", false, event, context));
ponder.on("InvestmentCohortManager:Paused", ({ event, context }) => record("InvestmentCohortManager", true, event, context));
ponder.on("InvestmentCohortManager:Unpaused", ({ event, context }) => record("InvestmentCohortManager", false, event, context));
ponder.on("Marketplace:Paused", ({ event, context }) => record("Marketplace", true, event, context));
ponder.on("Marketplace:Unpaused", ({ event, context }) => record("Marketplace", false, event, context));
ponder.on("HousingManager:Paused", ({ event, context }) => record("HousingManager", true, event, context));
ponder.on("HousingManager:Unpaused", ({ event, context }) => record("HousingManager", false, event, context));
ponder.on("CommerceDisputes:Paused", ({ event, context }) => record("CommerceDisputes", true, event, context));
ponder.on("CommerceDisputes:Unpaused", ({ event, context }) => record("CommerceDisputes", false, event, context));
ponder.on("StoreCatalog:Paused", ({ event, context }) => record("StoreCatalog", true, event, context));
ponder.on("StoreCatalog:Unpaused", ({ event, context }) => record("StoreCatalog", false, event, context));
ponder.on("WorkOffers:Paused", ({ event, context }) => record("WorkOffers", true, event, context));
ponder.on("WorkOffers:Unpaused", ({ event, context }) => record("WorkOffers", false, event, context));

ponder.get("/communities/:communityId/module-pause", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const rows = await c.db.select().from(modulePauseState).where(eq(modulePauseState.communityId, communityId));
  return c.json(serialize({ communityId, items: rows, pausedModules: rows.filter((r) => r.paused).map((r) => r.moduleKey) }));
});
