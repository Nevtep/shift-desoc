import { and, asc, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { capitalCommitments, capitalMilestones, capitalPlans } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { findRow } from "../store/find-row";
import { resolveExpectedModule } from "./treasury-resolve";
import { readInvestmentToken } from "./investment-token";
import { recordTreasuryInflow } from "./safe-inflows";
import { parseCommunityId, parsePage, serialize, toDate } from "./api-utils";
import {
  buildCommitmentId,
  buildMilestoneId,
  buildPlanId,
  reduceCommitment,
  reduceMilestone,
  reducePlan,
  type CommitmentEvent,
  type MilestoneEvent,
  type MilestoneState,
  type PlanEvent,
  type PlanState,
} from "./capital-plans";

const CONTRACT = "InvestmentCohortManager" as const;

const savePlan = async (context: any, state: PlanState, event: any, treasury?: string) => {
  const at = toDate(BigInt(event.block.timestamp));
  const values = {
    status: state.status,
    totalCommit: state.totalCommit,
    investors: state.investors,
    releasedTranches: state.releasedTranches,
    releasedTotal: state.releasedTotal,
    ...(treasury ? { treasury } : {}),
    updatedAt: at,
  };
  await context.db
    .insert(capitalPlans)
    .values({
      id: buildPlanId(state.communityId, state.planId),
      communityId: state.communityId,
      planId: state.planId,
      termsHash: state.termsHash,
      tranches: state.tranches,
      cohortIds: JSON.stringify(state.cohortIds),
      createdAt: at,
      ...values,
    })
    .onConflictDoUpdate(values);
};

/** Load, reduce and save one plan; an event for a plan created before the start block is skipped. */
const applyPlan = async (event: any, context: any, planId: number, build: PlanEvent, treasury?: string) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return null;
  const row = await findRow(context.db, capitalPlans, buildPlanId(resolved.communityId, planId));
  if (!row) return null;
  const current: PlanState = {
    communityId: row.communityId,
    planId: row.planId,
    termsHash: row.termsHash,
    tranches: row.tranches,
    cohortIds: JSON.parse(row.cohortIds) as number[],
    status: row.status as PlanState["status"],
    totalCommit: row.totalCommit,
    investors: row.investors,
    releasedTranches: row.releasedTranches,
    releasedTotal: row.releasedTotal,
  };
  await savePlan(context, reducePlan(current, build), event, treasury);
  return resolved;
};

const saveMilestone = async (context: any, state: MilestoneState, event: any) => {
  const values = {
    status: state.status,
    evidenceHash: state.evidenceHash,
    windowEnd: state.windowEnd,
    votesFor: state.votesFor,
    votesAgainst: state.votesAgainst,
    attestedOk: state.attestedOk,
    attestedRejected: state.attestedRejected,
    releasedTotal: state.releasedTotal,
    updatedAt: toDate(BigInt(event.block.timestamp)),
  };
  await context.db
    .insert(capitalMilestones)
    .values({ id: buildMilestoneId(state.communityId, state.planId, state.tranche), communityId: state.communityId, planId: state.planId, tranche: state.tranche, ...values })
    .onConflictDoUpdate(values);
};

const applyMilestone = async (event: any, context: any, planId: number, tranche: number, build: MilestoneEvent) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return;
  const id = buildMilestoneId(resolved.communityId, planId, tranche);
  const row = await findRow(context.db, capitalMilestones, id);
  const current: MilestoneState | null = row
    ? { ...row, status: row.status as MilestoneState["status"] }
    : null;
  if (!current && build.kind !== "released" && build.kind !== "submitted") return; // submitted before the start block
  const next = reduceMilestone(current, build.kind === "released" ? { ...build, communityId: resolved.communityId, planId, tranche } : build);
  await saveMilestone(context, next, event);
};

const applyCommitment = async (event: any, context: any, kind: CommitmentEvent["kind"]) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return;
  const planId = Number(event.args.planId);
  const investor = String(event.args.investor).toLowerCase();
  const id = buildCommitmentId(resolved.communityId, planId, investor);
  const row = await findRow(context.db, capitalCommitments, id);
  const next = reduceCommitment(row ? { communityId: row.communityId, planId: row.planId, investor: row.investor, committed: row.committed, refunded: row.refunded } : null, {
    kind,
    communityId: resolved.communityId,
    planId,
    investor,
    amount: BigInt(event.args.amount),
  });
  const values = { committed: next.committed, refunded: next.refunded, updatedAt: toDate(BigInt(event.block.timestamp)) };
  await context.db
    .insert(capitalCommitments)
    .values({ id, communityId: resolved.communityId, planId, investor, ...values })
    .onConflictDoUpdate(values);
  if (kind === "committed") {
    await applyPlan(event, context, planId, { kind: "committed", amount: BigInt(event.args.amount), newInvestor: !row || row.committed === 0n });
  }
};

ponder.on("InvestmentCohortManager:PlanCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return;
  const state = reducePlan(null, {
    kind: "created",
    communityId: resolved.communityId,
    planId: Number(event.args.planId),
    termsHash: String(event.args.termsHash),
    tranches: Number(event.args.tranches),
    cohortIds: (event.args.cohortIds as readonly bigint[]).map(Number),
  });
  await savePlan(context, state, event);
});

ponder.on("InvestmentCohortManager:Committed", async ({ event, context }) => applyCommitment(event, context, "committed"));
ponder.on("InvestmentCohortManager:RefundClaimed", async ({ event, context }) => applyCommitment(event, context, "refunded"));

ponder.on("InvestmentCohortManager:CommitmentsClosed", async ({ event, context }) => {
  await applyPlan(event, context, Number(event.args.planId), {
    kind: "closed",
    totalCommit: BigInt(event.args.totalCommit),
    investors: Number(event.args.investors),
  });
});

ponder.on("InvestmentCohortManager:RefundEnabled", async ({ event, context }) => {
  await applyPlan(event, context, Number(event.args.planId), { kind: "refundEnabled" });
});

ponder.on("InvestmentCohortManager:TrancheReleased", async ({ event, context }) => {
  const planId = Number(event.args.planId);
  const tranche = Number(event.args.tranche);
  const total = BigInt(event.args.total);
  await applyPlan(event, context, planId, { kind: "released", tranche, total }, String(event.args.treasury).toLowerCase());
  await applyMilestone(event, context, planId, tranche, { kind: "released", total });
  // The escrowed tranche reaches the community Safe (SHI-293): it is a treasury inflow (tranche 0 may release nothing),
  // independent of whether the plan itself was indexed (a plan created before the start block still moved money).
  const resolved = total > 0n ? await resolveExpectedModule(context, event, CONTRACT) : null;
  if (resolved) {
    await recordTreasuryInflow(context, event, {
      communityId: resolved.communityId,
      kind: "tranche_release",
      token: await readInvestmentToken(context, String(event.log.address)),
      amount: total,
      from: String(event.log.address),
      to: String(event.args.treasury),
    });
  }
});

ponder.on("InvestmentCohortManager:MilestoneSubmitted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return;
  const next = reduceMilestone(null, {
    kind: "submitted",
    communityId: resolved.communityId,
    planId: Number(event.args.planId),
    tranche: Number(event.args.tranche),
    evidenceHash: String(event.args.evidenceHash),
    windowEnd: BigInt(event.args.windowEnd),
  });
  await saveMilestone(context, next, event);
});

ponder.on("InvestmentCohortManager:MilestoneVoted", async ({ event, context }) =>
  applyMilestone(event, context, Number(event.args.planId), Number(event.args.tranche), {
    kind: "voted",
    support: Boolean(event.args.support),
    weight: BigInt(event.args.weight),
  })
);
ponder.on("InvestmentCohortManager:MilestoneAttested", async ({ event, context }) =>
  applyMilestone(event, context, Number(event.args.planId), Number(event.args.tranche), { kind: "attested", ok: Boolean(event.args.ok) })
);
ponder.on("InvestmentCohortManager:MilestoneValidated", async ({ event, context }) =>
  applyMilestone(event, context, Number(event.args.planId), Number(event.args.tranche), { kind: "validated" })
);
ponder.on("InvestmentCohortManager:MilestoneFailed", async ({ event, context }) =>
  applyMilestone(event, context, Number(event.args.planId), Number(event.args.tranche), { kind: "failed" })
);

ponder.get("/communities/:communityId/capital-plans", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const rows = await c.db
    .select()
    .from(capitalPlans)
    .where(eq(capitalPlans.communityId, communityId))
    .orderBy(desc(capitalPlans.planId))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, items: rows.map((r) => ({ ...r, cohortIds: JSON.parse(r.cohortIds) })), nextOffset: offset + rows.length }));
});

ponder.get("/communities/:communityId/capital-plans/:planId", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  const planId = Number(c.req.param("planId"));
  if (!communityId || !Number.isInteger(planId) || planId <= 0) return c.json({ error: "invalid identifiers" }, 400);
  const plans = await c.db.select().from(capitalPlans).where(eq(capitalPlans.id, buildPlanId(communityId, planId))).limit(1);
  const plan = plans[0];
  if (!plan) return c.json({ error: "not found" }, 404);
  const scope = and(eq(capitalMilestones.communityId, communityId), eq(capitalMilestones.planId, planId));
  const [milestones, commitments] = await Promise.all([
    c.db.select().from(capitalMilestones).where(scope).orderBy(asc(capitalMilestones.tranche)),
    c.db
      .select()
      .from(capitalCommitments)
      .where(and(eq(capitalCommitments.communityId, communityId), eq(capitalCommitments.planId, planId))),
  ]);
  return c.json(serialize({ plan: { ...plan, cohortIds: JSON.parse(plan.cohortIds) }, milestones, commitments }));
});
