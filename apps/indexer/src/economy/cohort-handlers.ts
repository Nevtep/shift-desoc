import { and, asc, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import {
  cohortConfig,
  cohortInvestments,
  cohortInvestors,
  cohorts,
  investmentRounds,
  milestoneObjections,
  roundMilestones,
} from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "./api-utils";
import {
  buildCohortId,
  buildCohortInvestorId,
  owedTotalOf,
  reduceCohort,
  roiProgressBpsOf,
  type CohortEvent,
  type CohortState,
} from "./cohorts";
import { findRow } from "../store/find-row";
import { recordInvestorApprovalContract } from "./investor-approval-handlers";

const CONTRACT = "CohortRegistry" as const;

const rowToCohort = (row: any): CohortState => ({
  communityId: row.communityId,
  cohortId: row.cohortId,
  projectId: row.projectId,
  manager: row.manager ?? null,
  shareBps: row.shareBps,
  targetRoiBps: row.targetRoiBps,
  targetAmount: row.targetAmount,
  minAmount: row.minAmount,
  termsHash: row.termsHash,
  status: row.status,
  raised: row.raised,
  released: row.released,
  recovered: row.recovered,
  releasesStopped: row.releasesStopped,
  reservedBps: row.reservedBps,
  collectingBps: row.collectingBps,
  investors: row.investors,
  createdAtBlock: row.createdAtBlock,
  updatedAtBlock: row.updatedAtBlock,
  lastEventName: row.lastEventName,
  lastEventTxHash: row.lastEventTxHash,
});

export const loadCohort = async (db: any, communityId: number, cohortId: number): Promise<CohortState | null> => {
  const row = await findRow(db, cohorts, buildCohortId(communityId, cohortId));
  return row ? rowToCohort(row) : null;
};

const saveCohort = async (context: any, state: CohortState, event: any) => {
  const at = toDate(BigInt(event.block.timestamp));
  const { communityId, cohortId, createdAtBlock, ...rest } = state;
  const values = { ...rest, updatedAt: at };
  await context.db
    .insert(cohorts)
    .values({ id: buildCohortId(communityId, cohortId), communityId, cohortId, createdAtBlock, createdAt: at, ...values })
    .onConflictDoUpdate(values);
};

const meta = (event: any) => ({ blockNumber: BigInt(event.block.number), txHash: String(event.transaction.hash) });

/** Load, reduce and save one cohort; an event for a cohort created before the start block is skipped. */
const apply = async (event: any, context: any, build: (current: CohortState) => CohortEvent) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return null;
  const current = await loadCohort(context.db, resolved.communityId, Number(event.args.cohortId));
  if (!current) return null;
  await saveCohort(context, reduceCohort(current, build(current)), event);
  return resolved;
};

const saveConfig = async (context: any, event: any, communityId: number, patch: Record<string, string | null>) => {
  const values = { ...patch, updatedAt: toDate(BigInt(event.block.timestamp)) };
  await context.db.insert(cohortConfig).values({ communityId, ...values }).onConflictDoUpdate(values);
};

ponder.on("CohortRegistry:CohortCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return;
  const config = await context.db.find(cohortConfig, { communityId: resolved.communityId });
  const state = reduceCohort(null, {
    kind: "created",
    communityId: resolved.communityId,
    cohortId: Number(event.args.cohortId),
    projectId: BigInt(event.args.projectId),
    // Only the stored cohort manager can create a cohort, and it is the one that finishes it.
    manager: config?.cohortManager ?? null,
    shareBps: Number(event.args.shareBps),
    targetRoiBps: Number(event.args.targetRoiBps),
    targetAmount: BigInt(event.args.targetAmount),
    minAmount: BigInt(event.args.minAmount),
    termsHash: String(event.args.termsHash),
    ...meta(event),
  });
  await saveCohort(context, state, event);
});

// The investment in escrow: raises the cohort and the investor's weight. The SBT row comes from the round's `Invested`.
ponder.on("CohortRegistry:InvestmentAdded", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return;
  const cohortId = Number(event.args.cohortId);
  const investor = String(event.args.investor).toLowerCase();
  const amount = BigInt(event.args.amount);
  const id = buildCohortInvestorId(resolved.communityId, cohortId, investor);
  const row = await findRow(context.db, cohortInvestors, id);
  const tokenIds: string[] = row ? JSON.parse(row.tokenIds) : [];
  const tokenId = String(event.args.tokenId);
  // A replayed log finds its token already counted: nothing is raised twice.
  if (tokenIds.includes(tokenId)) return;
  const values = {
    invested: (row?.invested ?? 0n) + amount,
    tokenIds: JSON.stringify([...tokenIds, tokenId]),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  };
  await context.db.insert(cohortInvestors).values({ id, communityId: resolved.communityId, cohortId, investor, ...values }).onConflictDoUpdate(values);
  const current = await loadCohort(context.db, resolved.communityId, cohortId);
  if (!current) return;
  await saveCohort(context, reduceCohort(current, { kind: "invested", amount, newInvestor: !row, ...meta(event) }), event);
});

ponder.on("CohortRegistry:RoundClosed", ({ event, context }) =>
  apply(event, context, () => ({ kind: "closed", raised: BigInt(event.args.raised), ...meta(event) }))
);
ponder.on("CohortRegistry:RoundFailed", ({ event, context }) =>
  apply(event, context, () => ({ kind: "failed", raised: BigInt(event.args.raised), ...meta(event) }))
);
ponder.on("CohortRegistry:ShareReleased", ({ event, context }) =>
  apply(event, context, () => ({ kind: "released", releasedTotal: BigInt(event.args.releasedTotal), ...meta(event) }))
);
ponder.on("CohortRegistry:ReleasesStopped", ({ event, context }) =>
  apply(event, context, () => ({ kind: "stopped", releasedTotal: BigInt(event.args.releasedTotal), ...meta(event) }))
);
ponder.on("CohortRegistry:CohortPaid", ({ event, context }) =>
  apply(event, context, () => ({ kind: "paid", recoveredTotal: BigInt(event.args.newRecoveredTotal), ...meta(event) }))
);
ponder.on("CohortRegistry:CohortCompleted", ({ event, context }) =>
  apply(event, context, () => ({ kind: "completed", recoveredTotal: BigInt(event.args.finalRecoveredTotal), ...meta(event) }))
);

ponder.on("CohortRegistry:RevenueRouterUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return;
  await saveConfig(context, event, resolved.communityId, { revenueRouter: String(event.args.newRouter).toLowerCase() });
});

ponder.on("CohortRegistry:CohortManagerUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return;
  await saveConfig(context, event, resolved.communityId, { cohortManager: String(event.args.newManager).toLowerCase() });
});

// Set once. InvestorApproval is not a registry module: this announcement is how its events are attributed.
ponder.on("CohortRegistry:InvestorApprovalSet", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return;
  const address = String(event.args.investorApproval).toLowerCase();
  if (!(await recordInvestorApprovalContract(context, resolved.communityId, address))) return;
  await saveConfig(context, event, resolved.communityId, { investorApproval: address });
});

// --- API -------------------------------------------------------------------------

const present = (row: any) => ({ ...row, owedTotal: owedTotalOf(row), roiProgressBps: roiProgressBpsOf(row) });

ponder.get("/communities/:communityId/cohorts", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const [rows, config] = await Promise.all([
    c.db.select().from(cohorts).where(eq(cohorts.communityId, communityId)).orderBy(desc(cohorts.cohortId)).limit(limit).offset(offset),
    c.db.select().from(cohortConfig).where(eq(cohortConfig.communityId, communityId)).limit(1),
  ]);
  return c.json(serialize({ communityId, config: config[0] ?? null, items: rows.map(present), nextOffset: offset + rows.length }));
});

ponder.get("/communities/:communityId/cohorts/:cohortId", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  const cohortId = Number(c.req.param("cohortId"));
  if (!communityId || !Number.isInteger(cohortId) || cohortId <= 0) return c.json({ error: "invalid identifiers" }, 400);
  const rows = await c.db.select().from(cohorts).where(eq(cohorts.id, buildCohortId(communityId, cohortId))).limit(1);
  const row = rows[0];
  if (!row) return c.json({ error: "not found" }, 404);
  const [rounds, milestones, objections, investors, investments] = await Promise.all([
    c.db.select().from(investmentRounds).where(eq(investmentRounds.id, buildCohortId(communityId, cohortId))).limit(1),
    c.db
      .select()
      .from(roundMilestones)
      .where(and(eq(roundMilestones.communityId, communityId), eq(roundMilestones.cohortId, cohortId)))
      .orderBy(asc(roundMilestones.tranche)),
    c.db
      .select()
      .from(milestoneObjections)
      .where(and(eq(milestoneObjections.communityId, communityId), eq(milestoneObjections.cohortId, cohortId))),
    c.db.select().from(cohortInvestors).where(and(eq(cohortInvestors.communityId, communityId), eq(cohortInvestors.cohortId, cohortId))),
    c.db
      .select()
      .from(cohortInvestments)
      .where(and(eq(cohortInvestments.communityId, communityId), eq(cohortInvestments.cohortId, cohortId)))
      .orderBy(desc(cohortInvestments.blockNumber)),
  ]);
  const round = rounds[0] ? { ...rounds[0], trancheBps: JSON.parse(rounds[0].trancheBps) as number[] } : null;
  return c.json(
    serialize({
      cohort: present(row),
      round,
      milestones: milestones.map((m) => ({ ...m, objections: objections.filter((o) => o.tranche === m.tranche) })),
      investors: investors.map((i) => ({ ...i, tokenIds: JSON.parse(i.tokenIds) as string[] })),
      investments,
    })
  );
});

ponder.get("/communities/:communityId/investments", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const investor = c.req.query("investor")?.toLowerCase();
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const rows = await c.db
    .select()
    .from(cohortInvestments)
    .where(
      investor
        ? and(eq(cohortInvestments.communityId, communityId), eq(cohortInvestments.investor, investor))
        : eq(cohortInvestments.communityId, communityId)
    )
    .orderBy(desc(cohortInvestments.blockNumber))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, items: rows, nextOffset: offset + rows.length }));
});
