import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { cohortInvestments, cohorts, investorEntries } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "./api-utils";
import { buildCohortId, reduceCohort, type CohortEvent, type CohortState } from "./cohorts";
import { findRow } from "../store/find-row";
import { readInvestmentToken } from "./investment-token";
import { recordTreasuryInflow } from "./safe-inflows";

const loadCohort = async (context: any, communityId: number, cohortId: number): Promise<CohortState | null> => {
  const row = await findRow(context.db, cohorts, buildCohortId(communityId, cohortId));
  if (!row) return null;
  return {
    communityId: row.communityId,
    cohortId: row.cohortId,
    targetRoiBps: row.targetRoiBps,
    priorityWeight: row.priorityWeight,
    termsHash: row.termsHash,
    active: row.active,
    completed: row.completed,
    investedTotal: row.investedTotal,
    recoveredTotal: row.recoveredTotal,
    createdAtBlock: row.createdAtBlock,
    updatedAtBlock: row.updatedAtBlock,
    lastEventName: row.lastEventName,
    lastEventTxHash: row.lastEventTxHash,
  };
};

const saveCohort = async (context: any, state: CohortState, event: any) => {
  const at = toDate(BigInt(event.block.timestamp));
  const values = {
    targetRoiBps: state.targetRoiBps,
    priorityWeight: state.priorityWeight,
    termsHash: state.termsHash,
    active: state.active,
    completed: state.completed,
    investedTotal: state.investedTotal,
    recoveredTotal: state.recoveredTotal,
    updatedAtBlock: state.updatedAtBlock,
    lastEventName: state.lastEventName,
    lastEventTxHash: state.lastEventTxHash,
    updatedAt: at,
  };
  await context.db
    .insert(cohorts)
    .values({
      id: buildCohortId(state.communityId, state.cohortId),
      communityId: state.communityId,
      cohortId: state.cohortId,
      createdAtBlock: state.createdAtBlock,
      createdAt: at,
      ...values,
    })
    .onConflictDoUpdate(values);
};

const meta = (event: any) => ({
  blockNumber: BigInt(event.block.number),
  txHash: String(event.transaction.hash),
});

const apply = async (
  contract: "CohortRegistry" | "InvestmentCohortManager",
  event: any,
  context: any,
  cohortId: number,
  build: () => CohortEvent
) => {
  const resolved = await resolveOrAlert(context, event, contract);
  if (!resolved) return;
  const current = await loadCohort(context, resolved.communityId, cohortId);
  if (!current) return; // event for a cohort we never saw created (pre-start-block); skip safely
  await saveCohort(context, reduceCohort(current, build()), event);
};

ponder.on("CohortRegistry:CohortCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CohortRegistry");
  if (!resolved) return;
  const state = reduceCohort(null, {
    kind: "created",
    communityId: resolved.communityId,
    cohortId: Number(event.args.cohortId),
    targetRoiBps: Number(event.args.targetRoiBps),
    priorityWeight: Number(event.args.priorityWeight),
    termsHash: String(event.args.termsHash),
    ...meta(event),
  });
  await saveCohort(context, state, event);
});

ponder.on("CohortRegistry:InvestmentAdded", async ({ event, context }) => {
  await apply("CohortRegistry", event, context, Number(event.args.cohortId), () => ({
    kind: "invested",
    amount: BigInt(event.args.amount),
    ...meta(event),
  }));
});

ponder.on("CohortRegistry:CohortPaid", async ({ event, context }) => {
  await apply("CohortRegistry", event, context, Number(event.args.cohortId), () => ({
    kind: "paid",
    amount: BigInt(event.args.amount),
    recoveredTotal: BigInt(event.args.newRecoveredTotal),
    ...meta(event),
  }));
});

ponder.on("CohortRegistry:CohortCompleted", async ({ event, context }) => {
  await apply("CohortRegistry", event, context, Number(event.args.cohortId), () => ({
    kind: "completed",
    recoveredTotal: BigInt(event.args.finalRecoveredTotal),
    ...meta(event),
  }));
});

ponder.on("InvestmentCohortManager:CohortActivationUpdated", async ({ event, context }) => {
  await apply("InvestmentCohortManager", event, context, Number(event.args.cohortId), () => ({
    kind: "activation",
    active: Boolean(event.args.active),
    ...meta(event),
  }));
});

ponder.on("InvestmentCohortManager:InvestmentIssued", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "InvestmentCohortManager");
  if (!resolved) return;
  const tokenId = String(event.args.tokenId);
  await context.db
    .insert(cohortInvestments)
    .values({
      id: `${resolved.communityId}:${tokenId}`,
      communityId: resolved.communityId,
      cohortId: Number(event.args.cohortId),
      tokenId,
      investor: String(event.args.investor).toLowerCase(),
      weight: BigInt(event.args.weight),
      txHash: String(event.transaction.hash),
      blockNumber: BigInt(event.block.number),
      issuedAt: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
});

// Investor entry (SHI-289): the token already went to the treasury in the same transaction; the SBT issuance is
// projected by InvestmentIssued above, this row is the payment side (who paid how much to which treasury).
ponder.on("InvestmentCohortManager:InvestorEntered", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "InvestmentCohortManager");
  if (!resolved) return;
  await context.db
    .insert(investorEntries)
    .values({
      id: `${event.transaction.hash}:${event.log.logIndex}`,
      communityId: resolved.communityId,
      cohortId: Number(event.args.cohortId),
      investor: String(event.args.investor).toLowerCase(),
      tokenId: String(event.args.tokenId),
      treasury: String(event.args.treasury).toLowerCase(),
      amount: BigInt(event.args.amount),
      txHash: String(event.transaction.hash),
      blockNumber: BigInt(event.block.number),
      at: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
  await recordTreasuryInflow(context, event, {
    communityId: resolved.communityId,
    kind: "investor_entry",
    token: await readInvestmentToken(context, String(event.log.address)),
    amount: BigInt(event.args.amount),
    from: String(event.args.investor),
    to: String(event.args.treasury),
  });
});

// A cohort created through the manager reports whether it starts active.
ponder.on("InvestmentCohortManager:CohortCreated", async ({ event, context }) => {
  await apply("InvestmentCohortManager", event, context, Number(event.args.cohortId), () => ({
    kind: "activation",
    active: Boolean(event.args.active),
    ...meta(event),
  }));
});

// --- API -------------------------------------------------------------------------

/**
 * `weight` is a uint128 on chain and a bigint column here. Consumers written against the old uint32 column read it as a
 * JSON number, so it stays a number (exact up to 2^53) and `weightExact` carries the full decimal string.
 */
const numericWeight = (weight: bigint) => ({ weight: Number(weight), weightExact: weight.toString() });

const roiProgressBps = (invested: bigint, recovered: bigint, targetRoiBps: number) => {
  const target = (invested * BigInt(targetRoiBps)) / 10000n;
  if (target === 0n) return 0;
  const bps = Number((recovered * 10000n) / target);
  return Math.min(bps, 10000);
};

ponder.get("/communities/:communityId/cohorts", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const rows = await c.db
    .select()
    .from(cohorts)
    .where(eq(cohorts.communityId, communityId))
    .orderBy(desc(cohorts.cohortId))
    .limit(limit)
    .offset(offset);
  return c.json(
    serialize({
      communityId,
      items: rows.map((r) => ({ ...r, roiProgressBps: roiProgressBps(r.investedTotal, r.recoveredTotal, r.targetRoiBps) })),
      nextOffset: offset + rows.length,
    })
  );
});

ponder.get("/communities/:communityId/cohorts/:cohortId", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  const cohortId = Number(c.req.param("cohortId"));
  if (!communityId || !Number.isInteger(cohortId) || cohortId <= 0) return c.json({ error: "invalid identifiers" }, 400);
  const rows = await c.db.select().from(cohorts).where(eq(cohorts.id, buildCohortId(communityId, cohortId))).limit(1);
  const row = rows[0];
  if (!row) return c.json({ error: "not found" }, 404);
  const investments = await c.db
    .select()
    .from(cohortInvestments)
    .where(and(eq(cohortInvestments.communityId, communityId), eq(cohortInvestments.cohortId, cohortId)))
    .orderBy(desc(cohortInvestments.blockNumber));
  const byInvestor = new Map<string, { investor: string; weight: bigint; tokens: number }>();
  for (const inv of investments) {
    const cur = byInvestor.get(inv.investor) ?? { investor: inv.investor, weight: 0n, tokens: 0 };
    cur.weight += inv.weight;
    cur.tokens += 1;
    byInvestor.set(inv.investor, cur);
  }
  return c.json(
    serialize({
      cohort: { ...row, roiProgressBps: roiProgressBps(row.investedTotal, row.recoveredTotal, row.targetRoiBps) },
      investors: [...byInvestor.values()].map((i) => ({ ...i, ...numericWeight(i.weight) })),
      investments: investments.map((i) => ({ ...i, ...numericWeight(i.weight) })),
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
  return c.json(serialize({ communityId, items: rows.map((r) => ({ ...r, ...numericWeight(r.weight) })), nextOffset: offset + rows.length }));
});

ponder.get("/communities/:communityId/investor-entries", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const investor = c.req.query("investor")?.toLowerCase();
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const rows = await c.db
    .select()
    .from(investorEntries)
    .where(investor ? and(eq(investorEntries.communityId, communityId), eq(investorEntries.investor, investor)) : eq(investorEntries.communityId, communityId))
    .orderBy(desc(investorEntries.blockNumber))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, items: rows, nextOffset: offset + rows.length }));
});
