import { ponder } from "../ponder";
import { parseAbi } from "viem";

import {
  cohortConfig,
  cohortInvestments,
  cohortInvestors,
  cohorts,
  investmentRounds,
  milestoneObjections,
  roundDisputes,
  roundMilestones,
} from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { InconsistentEvent } from "../store/event-rows";
import { findRow } from "../store/find-row";
import { toDate } from "./api-utils";
import {
  buildCohortId,
  buildCohortInvestorId,
  buildRoundDisputeId,
  buildRoundMilestoneId,
  isCohortMajority,
  milestoneStatusLabel,
} from "./cohorts";
import { readInvestmentToken } from "./investment-token";
import { resolveRoundByCohortId, resolveRoundEvent } from "./round-resolve";
import { recordTreasuryInflow } from "./safe-inflows";

// Rounds of InvestmentCohortManager (SHI-333): one round is one cohort (round id == cohort id). The money stays in the
// manager's escrow until a tranche is released to the community Safe. A replaced manager keeps running the rounds it
// created: only RoundCreated and ArbitratorUpdated need the active manager, every other event resolves by the round's
// recorded manager (round-resolve).
const CONTRACT = "InvestmentCohortManager" as const;

const roundAbi = parseAbi([
  "struct RoundTerms { uint256 projectId; uint16 shareBps; uint16 targetRoiBps; uint256 targetAmount; uint256 minAmount; uint64 deadline; uint64 objectionWindow; bytes32 documentHash; uint16[] trancheBps; uint64[] dueDates; bytes32[] milestoneHashes; }",
  "function getRound(uint256 cohortId) view returns (RoundTerms terms, address arb, uint8 released, bool refundOpen, uint256 releasedTotal, uint256 withdrawnTotal)",
]);

type RoundTerms = {
  deadline: bigint;
  objectionWindow: bigint;
  documentHash: string;
  trancheBps: readonly number[];
  dueDates: readonly bigint[];
  milestoneHashes: readonly string[];
};

const at = (event: any) => toDate(BigInt(event.block.timestamp));

/** Update an existing row; a row created before the start block (never projected) is skipped. */
const patch = async (context: any, table: any, id: string, next: (row: any) => Record<string, unknown> | null) => {
  const row = await findRow(context.db, table, id);
  if (!row) return null;
  const values = next(row);
  if (values) await context.db.update(table, { id }).set(values);
  return row;
};

const patchMilestone = (context: any, event: any, communityId: number, next: (row: any) => Record<string, unknown> | null) =>
  patch(context, roundMilestones, buildRoundMilestoneId(communityId, Number(event.args.cohortId), Number(event.args.tranche)), (row) => {
    const values = next(row);
    return values ? { ...values, updatedAt: at(event) } : null;
  });

ponder.on("InvestmentCohortManager:RoundCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return;
  const cohortId = Number(event.args.cohortId);
  const manager = String(event.log.address).toLowerCase();
  // The event carries only the hash: the terms are read from the round at this block.
  const [terms] = (await context.client.readContract({
    abi: roundAbi,
    address: manager,
    functionName: "getRound",
    args: [BigInt(cohortId)],
  })) as readonly [RoundTerms, ...unknown[]];
  const milestones = Math.max(terms.trancheBps.length - 1, 0);
  if (terms.milestoneHashes.length !== milestones || terms.dueDates.length !== milestones) {
    throw new InconsistentEvent("the lists of the round have different lengths");
  }
  const arbitrator = String(event.args.arbitrator).toLowerCase();
  await context.db
    .insert(investmentRounds)
    .values({
      id: buildCohortId(resolved.communityId, cohortId),
      communityId: resolved.communityId,
      cohortId,
      manager,
      termsHash: String(event.args.termsHash),
      documentHash: String(terms.documentHash),
      deadline: BigInt(terms.deadline),
      objectionWindow: BigInt(terms.objectionWindow),
      tranches: Number(event.args.tranches),
      trancheBps: JSON.stringify(terms.trancheBps.map(Number)),
      arbitrator: /^0x0{40}$/.test(arbitrator) ? null : arbitrator,
      releasedTranches: 0,
      releasedTotal: 0n,
      withdrawnTotal: 0n,
      refundOpen: false,
      dueDateShift: 0n,
      createdAt: at(event),
      updatedAt: at(event),
    })
    .onConflictDoNothing();
  // Milestone k releases tranche k (k >= 1); its due date and hash sit at index k - 1.
  for (let k = 1; k < terms.trancheBps.length; k += 1) {
    await context.db
      .insert(roundMilestones)
      .values({
        id: buildRoundMilestoneId(resolved.communityId, cohortId, k),
        communityId: resolved.communityId,
        cohortId,
        tranche: k,
        milestoneHash: String(terms.milestoneHashes[k - 1]),
        dueDate: BigInt(terms.dueDates[k - 1]!),
        status: "NONE",
        objectedWeight: 0n,
        objectors: 0,
        updatedAt: at(event),
      })
      .onConflictDoNothing();
  }
  await patch(context, cohorts, buildCohortId(resolved.communityId, cohortId), (row) => (row.manager ? null : { manager }));
});

// The investment SBT minted into the round (the escrow side is CohortRegistry's InvestmentAdded).
ponder.on("InvestmentCohortManager:Invested", async ({ event, context }) => {
  const resolved = await resolveRoundByCohortId(context, event);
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
      amount: BigInt(event.args.amount),
      txHash: String(event.transaction.hash),
      blockNumber: BigInt(event.block.number),
      issuedAt: at(event),
    })
    .onConflictDoNothing();
});

ponder.on("InvestmentCohortManager:TrancheReleased", async ({ event, context }) => {
  const resolved = await resolveRoundByCohortId(context, event, true);
  if (!resolved) return;
  const cohortId = Number(event.args.cohortId);
  const tranche = Number(event.args.tranche);
  const amount = BigInt(event.args.amount);
  const treasury = String(event.args.treasury).toLowerCase();
  await patch(context, investmentRounds, buildCohortId(resolved.communityId, cohortId), (row) =>
    row.releasedTranches > tranche
      ? null // replayed log
      : { releasedTranches: tranche + 1, releasedTotal: row.releasedTotal + amount, treasury, updatedAt: at(event) }
  );
  if (tranche > 0) await patchMilestone(context, event, resolved.communityId, () => ({ releasedAmount: amount }));
  // The escrowed tranche reaches the community Safe: a treasury inflow, whether or not the round itself was indexed.
  if (amount > 0n) {
    await recordTreasuryInflow(context, event, {
      communityId: resolved.communityId,
      kind: "tranche_release",
      token: await readInvestmentToken(context, String(event.log.address)),
      amount,
      from: String(event.log.address),
      to: treasury,
    });
  }
});

ponder.on("InvestmentCohortManager:MilestoneSubmitted", async ({ event, context }) => {
  const resolved = await resolveRoundByCohortId(context, event);
  if (!resolved) return;
  await patchMilestone(context, event, resolved.communityId, () => ({
    status: "SUBMITTED",
    evidenceHash: String(event.args.evidenceHash),
    windowEnd: BigInt(event.args.windowEnd),
  }));
});

// A cohort majority (more than half of what it raised) turns the milestone OBJECTED, as the contract does.
ponder.on("InvestmentCohortManager:MilestoneObjected", async ({ event, context }) => {
  const resolved = await resolveRoundByCohortId(context, event);
  if (!resolved) return;
  const communityId = resolved.communityId;
  const cohortId = Number(event.args.cohortId);
  const tranche = Number(event.args.tranche);
  const investor = String(event.args.investor).toLowerCase();
  const weight = BigInt(event.args.weight);
  const objectionId = `${buildRoundMilestoneId(communityId, cohortId, tranche)}:${investor}`;
  if (await findRow(context.db, milestoneObjections, objectionId)) return; // one objection per investor and milestone
  await context.db
    .insert(milestoneObjections)
    .values({ id: objectionId, communityId, cohortId, tranche, investor, weight, at: at(event) });
  const cohort = await findRow(context.db, cohorts, buildCohortId(communityId, cohortId));
  await patchMilestone(context, event, communityId, (row) => {
    const objectedWeight = row.objectedWeight + weight;
    const majority = row.status === "SUBMITTED" && cohort !== null && isCohortMajority(objectedWeight, cohort.raised);
    return {
      objectedWeight,
      objectors: row.objectors + 1,
      ...(majority ? { status: "OBJECTED", objectedAt: BigInt(event.block.timestamp) } : {}),
    };
  });
});

ponder.on("InvestmentCohortManager:DisputeRequest", async ({ event, context }) => {
  const resolved = await resolveRoundEvent(context, event, () => Number(event.args._externalDisputeID));
  if (!resolved) return;
  const arbitrator = String(event.args._arbitrator).toLowerCase();
  const disputeId = BigInt(event.args._arbitratorDisputeID);
  await context.db
    .insert(roundDisputes)
    .values({
      id: buildRoundDisputeId(resolved.communityId, arbitrator, disputeId),
      communityId: resolved.communityId,
      cohortId: Number(event.args._externalDisputeID),
      arbitrator,
      disputeId,
      requestedAt: at(event),
    })
    .onConflictDoNothing();
});

ponder.on("InvestmentCohortManager:MilestoneDisputed", async ({ event, context }) => {
  const resolved = await resolveRoundByCohortId(context, event);
  if (!resolved) return;
  const disputeId = BigInt(event.args.disputeId);
  await patchMilestone(context, event, resolved.communityId, () => ({
    status: "DISPUTED",
    disputeId,
    disputedAt: BigInt(event.block.timestamp),
  }));
  const round = await findRow(context.db, investmentRounds, buildCohortId(resolved.communityId, Number(event.args.cohortId)));
  if (round?.arbitrator) {
    await patch(context, roundDisputes, buildRoundDisputeId(resolved.communityId, round.arbitrator, disputeId), () => ({
      tranche: Number(event.args.tranche),
    }));
  }
});

ponder.on("InvestmentCohortManager:Ruling", async ({ event, context }) => {
  const resolved = await resolveRoundEvent(
    context,
    event,
    async (communityId) =>
      (await findRow(context.db, roundDisputes, buildRoundDisputeId(communityId, String(event.args._arbitrator), BigInt(event.args._disputeID))))
        ?.cohortId ?? null
  );
  if (!resolved) return;
  const ruling = BigInt(event.args._ruling);
  const dispute = await patch(
    context,
    roundDisputes,
    buildRoundDisputeId(resolved.communityId, String(event.args._arbitrator), BigInt(event.args._disputeID)),
    () => ({ ruling, ruledAt: at(event) })
  );
  if (dispute?.tranche == null) return;
  await patch(context, roundMilestones, buildRoundMilestoneId(resolved.communityId, dispute.cohortId, dispute.tranche), () => ({
    ruling,
    updatedAt: at(event),
  }));
});

ponder.on("InvestmentCohortManager:MilestoneResolved", async ({ event, context }) => {
  const resolved = await resolveRoundByCohortId(context, event);
  if (!resolved) return;
  await patchMilestone(context, event, resolved.communityId, () => ({ status: milestoneStatusLabel(Number(event.args.status)) }));
});

// Review time of a met milestone moves every later due date out; only milestones still to submit change.
ponder.on("InvestmentCohortManager:DueDatesShifted", async ({ event, context }) => {
  const resolved = await resolveRoundByCohortId(context, event);
  if (!resolved) return;
  const communityId = resolved.communityId;
  const cohortId = Number(event.args.cohortId);
  const total = BigInt(event.args.totalShift);
  const round = await patch(context, investmentRounds, buildCohortId(communityId, cohortId), () => ({
    dueDateShift: total,
    updatedAt: at(event),
  }));
  if (!round) return;
  const delta = total - BigInt(round.dueDateShift);
  if (delta === 0n) return;
  for (let k = 1; k < round.tranches; k += 1) {
    await patch(context, roundMilestones, buildRoundMilestoneId(communityId, cohortId, k), (row) =>
      row.status === "NONE" ? { dueDate: BigInt(row.dueDate) + delta, updatedAt: at(event) } : null
    );
  }
});

ponder.on("InvestmentCohortManager:RefundOpened", async ({ event, context }) => {
  const resolved = await resolveRoundByCohortId(context, event);
  if (!resolved) return;
  await patch(context, investmentRounds, buildCohortId(resolved.communityId, Number(event.args.cohortId)), () => ({
    refundOpen: true,
    updatedAt: at(event),
  }));
});

// One withdrawal per investor: the whole investment when the round failed (its SBTs end), else the unreleased part.
ponder.on("InvestmentCohortManager:Withdrawn", async ({ event, context }) => {
  const resolved = await resolveRoundByCohortId(context, event);
  if (!resolved) return;
  const communityId = resolved.communityId;
  const cohortId = Number(event.args.cohortId);
  const amount = BigInt(event.args.amount);
  const investor = await patch(
    context,
    cohortInvestors,
    buildCohortInvestorId(communityId, cohortId, String(event.args.investor)),
    (row) => (row.withdrawn != null ? null : { withdrawn: amount, withdrawnAt: at(event), updatedAt: at(event) })
  );
  if (!investor || investor.withdrawn != null) return; // unknown investor, or a replayed log
  await patch(context, investmentRounds, buildCohortId(communityId, cohortId), (row) => ({
    withdrawnTotal: row.withdrawnTotal + amount,
    updatedAt: at(event),
  }));
  const cohort = await findRow(context.db, cohorts, buildCohortId(communityId, cohortId));
  if (cohort?.status !== "FAILED") return; // a partial refund keeps collecting on the released part
  for (const tokenId of JSON.parse(investor.tokenIds) as string[]) {
    await patch(context, cohortInvestments, `${communityId}:${tokenId}`, () => ({ endedAt: at(event) }));
  }
});

ponder.on("InvestmentCohortManager:ArbitratorUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, CONTRACT);
  if (!resolved) return;
  const values = {
    arbitrator: String(event.args.arbitrator).toLowerCase(),
    arbitratorExtraData: String(event.args.extraData),
    updatedAt: at(event),
  };
  await context.db.insert(cohortConfig).values({ communityId: resolved.communityId, ...values }).onConflictDoUpdate(values);
});
