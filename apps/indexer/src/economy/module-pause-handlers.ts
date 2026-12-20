import { eq } from "@ponder/core";
import { ponder } from "@/generated";

import { emitterMappingActive, modulePauseState } from "../../ponder.schema";
import { contractModuleKeyAllowlists } from "../discovery/module-key-allowlists";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, serialize, toDate } from "./api-utils";
import { reducePause } from "./module-pause";

const PAUSABLE_CONTRACTS = [
  "RevenueRouter",
  "TreasuryAdapter",
  "CohortRegistry",
  "InvestmentCohortManager",
  "Marketplace",
  "HousingManager",
  "CommerceDisputes",
  "StoreCatalog",
  "WorkOffers",
] as const;
type PausableContract = (typeof PAUSABLE_CONTRACTS)[number];

const pausableKeys = new Set<string>(PAUSABLE_CONTRACTS.flatMap((contract) => contractModuleKeyAllowlists[contract]));

/** Kept also while the contract is not the registered one: it can be registered again. */
const record = async (contract: PausableContract, paused: boolean, event: any, context: any) => {
  await resolveOrAlert(context, event, contract);
  const next = reducePause(null, { paused, account: String(event.args.account), blockNumber: BigInt(event.block.number) });
  const values = { paused: next.paused, by: next.by, updatedAtBlock: next.updatedAtBlock, updatedAt: toDate(BigInt(event.block.timestamp)) };
  await context.db
    .insert(modulePauseState)
    .values({ moduleAddress: String(event.log.address).toLowerCase(), ...values })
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
  const registered = await c.db.select().from(emitterMappingActive).where(eq(emitterMappingActive.communityId, communityId));
  const items = await Promise.all(
    registered
      .filter(({ moduleKey }) => pausableKeys.has(moduleKey))
      .map(async ({ moduleKey, emitterAddress }) => {
        const [state] = await c.db.select().from(modulePauseState).where(eq(modulePauseState.moduleAddress, emitterAddress)).limit(1);
        return state ? [{ id: `${communityId}:${moduleKey}`, communityId, moduleKey, ...state }] : [];
      })
  ).then((rows) => rows.flat());
  return c.json(serialize({ communityId, items, pausedModules: items.filter((r) => r.paused).map((r) => r.moduleKey) }));
});
