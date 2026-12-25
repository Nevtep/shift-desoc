import { and, eq } from "@ponder/core";
import { ponder } from "../ponder";
import { parseAbi } from "viem";

import { cohorts, investorApprovalContracts, investorApprovals, investorObjectionWindows, investorObjections } from "../../ponder.schema";
import { moduleKeys } from "../discovery/module-keys";
import { resolveCommunityFromEmitter } from "../discovery/resolve-community-from-emitter";
import { writeUnmappedEmitterTelemetry } from "../discovery/unmapped-emitter-telemetry";
import { findRow } from "../store/find-row";
import { isContractRefusal } from "../rpc/contract-refusal";
import { parseCommunityId, serialize, toDate } from "./api-utils";
import { isCohortMajority, owedTotalOf } from "./cohorts";

/**
 * InvestorApproval (SHI-333) is not a registry module: CohortRegistry (or the Marketplace) announces it with
 * `InvestorApprovalSet`, and its ABI is indexed on any emitter. Events are accepted only from an announced contract; any
 * other emitter leaves unmapped-emitter telemetry.
 */
const approvalCommunity = async (context: any, event: any, eventName: string): Promise<number | null> => {
  const emitter = String(event.log.address).toLowerCase();
  const row = await context.db.find(investorApprovalContracts, { address: emitter });
  if (row) return row.communityId;
  await writeUnmappedEmitterTelemetry({
    db: context.db,
    chainId: Number(context.network?.chainId ?? 0),
    emitterAddress: emitter,
    moduleKeyHint: "INVESTOR_APPROVAL",
    eventName: `InvestorApproval:${eventName}`,
    blockNumber: BigInt(event.block.number),
    txHash: String(event.transaction.hash),
    logIndex: Number(event.log.logIndex),
    timestamp: toDate(BigInt(event.block.timestamp)),
  });
  return null;
};

const approvalAbi = parseAbi(["function cohortRegistry() view returns (address)"]);

// Current state: the registry's open mapping window, whatever block the announcement came in.
const LATEST_BLOCK = 2n ** 63n - 1n; // int8 max

/**
 * Remember an announced InvestorApproval contract (CohortRegistry or Marketplace `InvestorApprovalSet`). Any community
 * admin can announce any address, so the contract is accepted only when its immutable `cohortRegistry()` is this
 * community's CohortRegistry, and never moves to another community once mapped. Returns whether it was recorded.
 */
export const recordInvestorApprovalContract = async (context: any, communityId: number, address: string): Promise<boolean> => {
  const approval = address.toLowerCase();
  const skip = (reason: string, extra: Record<string, unknown> = {}) => {
    console.warn(`[indexer][investor-approval] ${reason}, skipped`, { communityId, investorApproval: approval, ...extra });
    return false;
  };
  const existing = await context.db.find(investorApprovalContracts, { address: approval });
  if (existing && existing.communityId !== communityId) {
    return skip("already mapped to another community", { mappedCommunityId: existing.communityId });
  }
  let registry: string;
  try {
    registry = String(await context.client.readContract({ abi: approvalAbi, address: approval, functionName: "cohortRegistry" })).toLowerCase();
  } catch (error) {
    if (!isContractRefusal(error)) throw error;
    return skip("cohortRegistry() unreadable (not an InvestorApproval)");
  }
  const owner = await resolveCommunityFromEmitter({
    db: context.db,
    emitterAddress: registry,
    blockNumber: LATEST_BLOCK,
    expectedModuleKeys: [moduleKeys.COHORT_REGISTRY],
  });
  if (!owner || owner.communityId !== communityId || owner.moduleKey !== moduleKeys.COHORT_REGISTRY) {
    return skip("cohortRegistry() is not this community's CohortRegistry", { cohortRegistry: registry });
  }
  if (!existing) await context.db.insert(investorApprovalContracts).values({ address: approval, communityId }).onConflictDoNothing();
  return true;
};

export const buildApprovalId = (communityId: number, kind: number, target: string, cohortId: number) =>
  `${communityId}:${kind}:${target.toLowerCase()}:${cohortId}`;
export const buildObjectionWindowId = (communityId: number, key: string) => `${communityId}:${key.toLowerCase()}`;

// Weights only grow: an investor who invested more since approving adds the difference, and the event's `weight` is
// that added part, never a total. `approvers` therefore counts approval calls, not distinct investors.
ponder.on("InvestorApproval:Approved", async ({ event, context }) => {
  const communityId = await approvalCommunity(context, event, "Approved");
  if (communityId === null) return;
  const cohortId = Number(event.args.cohortId);
  const kind = Number(event.args.kind);
  const target = String(event.args.target).toLowerCase();
  const id = buildApprovalId(communityId, kind, target, cohortId);
  const row = await findRow(context.db, investorApprovals, id);
  const values = {
    weight: (row?.weight ?? 0n) + BigInt(event.args.weight),
    approvers: (row?.approvers ?? 0) + 1,
    updatedAt: toDate(BigInt(event.block.timestamp)),
  };
  await context.db.insert(investorApprovals).values({ id, communityId, cohortId, kind, target, ...values }).onConflictDoUpdate(values);
});

ponder.on("InvestorApproval:ObjectionOpened", async ({ event, context }) => {
  const communityId = await approvalCommunity(context, event, "ObjectionOpened");
  if (communityId === null) return;
  const key = String(event.args.key).toLowerCase();
  await context.db
    .insert(investorObjectionWindows)
    .values({
      id: buildObjectionWindowId(communityId, key),
      communityId,
      key,
      endsAt: BigInt(event.args.endsAt),
      openedAt: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
});

ponder.on("InvestorApproval:Objected", async ({ event, context }) => {
  const communityId = await approvalCommunity(context, event, "Objected");
  if (communityId === null) return;
  const cohortId = Number(event.args.cohortId);
  const key = String(event.args.key).toLowerCase();
  const id = `${buildObjectionWindowId(communityId, key)}:${cohortId}`;
  const row = await findRow(context.db, investorObjections, id);
  const values = {
    weight: (row?.weight ?? 0n) + BigInt(event.args.weight),
    objectors: (row?.objectors ?? 0) + 1,
    updatedAt: toDate(BigInt(event.block.timestamp)),
  };
  await context.db.insert(investorObjections).values({ id, communityId, key, cohortId, ...values }).onConflictDoUpdate(values);
});

/** API routes only (`c.db`): cohorts still owed money, the only ones whose approval or objection counts. */
export const owedCohorts = async (api: any, communityId: number) =>
  (await api.select().from(cohorts).where(eq(cohorts.communityId, communityId))).filter((c: any) => owedTotalOf(c) > 0n);

/** A key is blocked when a majority of any one owed cohort objected (InvestorApproval.blocked). */
export const isBlocked = (owed: Array<{ cohortId: number; raised: bigint }>, objections: Array<{ cohortId: number; weight: bigint }>) =>
  owed.some((c) => isCohortMajority(objections.find((o) => o.cohortId === c.cohortId)?.weight ?? 0n, c.raised));

// --- API -------------------------------------------------------------------------

/**
 * Investor approval of one replacement address (kind 1 = revenue router, 2 = cohort manager). `approved` mirrors
 * InvestorApproval.isApproved: every owed cohort approved by a majority of its weight; true when nobody is owed.
 */
ponder.get("/communities/:communityId/investor-approvals", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  const kind = Number(c.req.query("kind"));
  const target = c.req.query("target")?.toLowerCase();
  if (!communityId || (kind !== 1 && kind !== 2) || !target || !/^0x[0-9a-f]{40}$/.test(target)) {
    return c.json({ error: "invalid community id, kind (1 router, 2 cohort manager) or target" }, 400);
  }
  const [owed, approvals] = await Promise.all([
    owedCohorts(c.db, communityId),
    c.db
      .select()
      .from(investorApprovals)
      .where(and(eq(investorApprovals.communityId, communityId), eq(investorApprovals.kind, kind), eq(investorApprovals.target, target))),
  ]);
  const items = owed.map((cohort: any) => {
    const approval = approvals.find((a) => a.cohortId === cohort.cohortId);
    const weight = approval?.weight ?? 0n;
    return {
      cohortId: cohort.cohortId,
      raised: cohort.raised,
      owedTotal: owedTotalOf(cohort),
      weight,
      approvers: approval?.approvers ?? 0,
      majority: isCohortMajority(weight, cohort.raised),
    };
  });
  return c.json(serialize({ communityId, kind, target, approved: items.every((i: any) => i.majority), items }));
});
