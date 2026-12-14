import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";
import { parseAbi } from "viem";

import {
  treasuryAdminOps,
  treasuryInflows,
  treasuryPolicies,
  treasuryPauses,
  treasuryPolicyEvents,
  treasurySafe,
  treasurySpends,
} from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { findRow } from "../store/find-row";
import { groupPolicies, type PolicyRow } from "./treasury";
import { recordTreasuryInflow as inflow } from "./safe-inflows";
import { parseCommunityId, parsePage, serialize, toDate } from "./api-utils";
import {
  buildAdminOpId,
  buildSpendId,
  deriveLimits,
  isPausedAt,
  type LimitPolicy,
  reduceAdminOp,
  reduceSafe,
  reduceTreasuryPause,
  type AdminOpState,
  type SafeEvent,
  type SafeState,
} from "./safe-treasury";

const safeReadAbi = parseAbi(["function getOwners() view returns (address[])", "function getThreshold() view returns (uint256)"]);

const rowToSafe = (row: any): SafeState => ({
  communityId: row.communityId,
  safe: row.safe,
  guard: row.guard,
  moduleGuard: row.moduleGuard,
  policyGuard: row.policyGuard,
  timelock: row.timelock,
  owners: JSON.parse(row.owners) as string[],
  threshold: row.threshold,
  guardInstalled: row.guardInstalled,
  modules: JSON.parse(row.modules) as string[],
});

const saveSafe = async (context: any, state: SafeState, event: any) => {
  const values = {
    safe: state.safe,
    guard: state.guard,
    moduleGuard: state.moduleGuard,
    policyGuard: state.policyGuard,
    timelock: state.timelock,
    owners: JSON.stringify(state.owners),
    threshold: state.threshold,
    guardInstalled: state.guardInstalled,
    modules: JSON.stringify(state.modules),
    updatedAtBlock: BigInt(event.block.number),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  };
  await context.db.insert(treasurySafe).values({ communityId: state.communityId, ...values }).onConflictDoUpdate(values);
};

const policyEvent = async (
  context: any,
  event: any,
  communityId: number,
  source: "adapter" | "guard" | "safe",
  kind: string,
  target?: string | null,
  value?: string | null
) => {
  await context.db
    .insert(treasuryPolicyEvents)
    .values({
      id: `${event.transaction.hash}:${event.log.logIndex}`,
      communityId,
      source,
      kind,
      target: target ? target.toLowerCase() : null,
      value: value ?? null,
      txHash: String(event.transaction.hash),
      blockNumber: BigInt(event.block.number),
      at: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
};

/** Called from the CommunityRegistry `ModuleAddressUpdated(treasuryVault)` handler: the Safe was registered. */
export async function projectTreasurySafeRegistered(
  context: any,
  event: any,
  input: { communityId: number; safe: string }
) {
  // The Safe is set up before the registry learns about it, so SafeSetup is never mapped to the community: read the
  // facts it carried (owners and threshold) on chain at the registration block.
  let owners: string[] = [];
  let threshold = 0n;
  try {
    const [o, th] = await Promise.all([
      context.client.readContract({ abi: safeReadAbi, address: input.safe, functionName: "getOwners" }),
      context.client.readContract({ abi: safeReadAbi, address: input.safe, functionName: "getThreshold" }),
    ]);
    owners = [...(o as readonly string[])];
    threshold = BigInt(th as bigint);
  } catch {
    // An EOA treasury (legacy dry runs) is not a Safe: keep the row with no custody facts.
  }
  const row = await findRow(context.db, treasurySafe, input.communityId as unknown as string);
  const next = reduceSafe(row ? rowToSafe(row) : null, { kind: "registered", communityId: input.communityId, safe: input.safe, owners, threshold });
  await saveSafe(context, next, event);
  await policyEvent(context, event, input.communityId, "safe", "registered", input.safe, threshold.toString());
}

const applySafe = async (event: any, context: any, build: SafeEvent, kind: string, target?: string, value?: string) => {
  const resolved = await resolveOrAlert(context, event, "Safe");
  if (!resolved) return;
  const row = await findRow(context.db, treasurySafe, resolved.communityId as unknown as string);
  if (!row) return;
  await saveSafe(context, reduceSafe(rowToSafe(row), build), event);
  await policyEvent(context, event, resolved.communityId, "safe", kind, target, value);
};

ponder.on("Safe:AddedOwner", ({ event, context }) =>
  applySafe(event, context, { kind: "ownerAdded", owner: String(event.args.owner) }, "owner_added", String(event.args.owner))
);
ponder.on("Safe:RemovedOwner", ({ event, context }) =>
  applySafe(event, context, { kind: "ownerRemoved", owner: String(event.args.owner) }, "owner_removed", String(event.args.owner))
);
ponder.on("Safe:ChangedThreshold", ({ event, context }) =>
  applySafe(event, context, { kind: "thresholdChanged", threshold: BigInt(event.args.threshold) }, "threshold_changed", undefined, String(event.args.threshold))
);
ponder.on("Safe:ChangedGuard", ({ event, context }) =>
  applySafe(event, context, { kind: "guardChanged", guard: String(event.args.guard) }, "guard_changed", String(event.args.guard))
);
ponder.on("Safe:ChangedModuleGuard", ({ event, context }) =>
  applySafe(event, context, { kind: "moduleGuardChanged", moduleGuard: String(event.args.moduleGuard) }, "module_guard_changed", String(event.args.moduleGuard))
);
ponder.on("Safe:EnabledModule", ({ event, context }) =>
  applySafe(event, context, { kind: "moduleEnabled", module: String(event.args.module) }, "module_enabled", String(event.args.module))
);
ponder.on("Safe:DisabledModule", ({ event, context }) =>
  applySafe(event, context, { kind: "moduleDisabled", module: String(event.args.module) }, "module_disabled", String(event.args.module))
);

// A Safe transaction ran. Tokens that left it are shown by the guard (limits on) or the token transfer handlers; this row
// proves that something executed even when the token is not indexed (limits are off by default, so no SpendExecuted).
const execution = async (event: any, context: any, outcome: "success" | "failure") => {
  const resolved = await resolveOrAlert(context, event, "Safe");
  if (!resolved) return;
  await context.db
    .insert(treasurySpends)
    .values({
      id: `${String(event.transaction.hash).toLowerCase()}:execution:${event.log.logIndex}`,
      communityId: resolved.communityId,
      kind: "execution",
      token: null,
      amount: null,
      windowSpent: null,
      windowCap: null,
      txHash: String(event.transaction.hash),
      blockNumber: BigInt(event.block.number),
      at: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
  await policyEvent(context, event, resolved.communityId, "safe", outcome === "success" ? "execution_success" : "execution_failure", null, String(event.args.payment));
};
ponder.on("Safe:ExecutionSuccess", ({ event, context }) => execution(event, context, "success"));
ponder.on("Safe:ExecutionFailure", ({ event, context }) => execution(event, context, "failure"));

ponder.on("Safe:SafeReceived", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Safe");
  if (!resolved) return;
  await inflow(context, event, resolved.communityId, "native", null, BigInt(event.args.value), String(event.args.sender), String(event.log.address));
});

// --- inflows ----------------------------------------------------------------------------------------------------------


// Community-token transfers into and out of the Safe. The token is the one ERC-20 whose address is a protocol module.
ponder.on("CommunityToken:Transfer", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CommunityToken");
  if (!resolved) return;
  const row = await findRow(context.db, treasurySafe, resolved.communityId as unknown as string);
  const safe = row?.safe as string | null | undefined;
  if (!safe) return;
  const from = String(event.args.from).toLowerCase();
  const to = String(event.args.to).toLowerCase();
  const token = String(event.log.address).toLowerCase();
  const amount = BigInt(event.args.value);
  if (to === safe && from !== safe) {
    await inflow(context, event, resolved.communityId, "token_transfer", token, amount, from, to);
  } else if (from === safe && to !== safe) {
    // Limits are off by default, so no SpendExecuted: record the outflow without a window. The guard's row replaces it.
    await context.db
      .insert(treasurySpends)
      .values({
        id: buildSpendId(String(event.transaction.hash), token),
        communityId: resolved.communityId,
        kind: "token_transfer",
        token,
        amount,
        windowSpent: null,
        windowCap: null,
        txHash: String(event.transaction.hash),
        blockNumber: BigInt(event.block.number),
        at: toDate(BigInt(event.block.timestamp)),
      })
      .onConflictDoNothing();
  }
});

// --- guard events ---------------------------------------------------------------------------------------------------

/** Guard events are accepted only from the guard the community's adapter announced (the contract has no fixed address). */
const guardCommunity = async (context: any, event: any): Promise<number | null> => {
  const communityId = Number(event.args.communityId);
  if (!Number.isInteger(communityId) || communityId <= 0) return null;
  const row = await findRow(context.db, treasurySafe, communityId as unknown as string);
  if (!row?.policyGuard || row.policyGuard !== String(event.log.address).toLowerCase()) return null;
  return communityId;
};

ponder.on("TreasuryAdapter:GuardSet", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "TreasuryAdapter");
  if (!resolved) return;
  const row = await findRow(context.db, treasurySafe, resolved.communityId as unknown as string);
  const next = reduceSafe(row ? rowToSafe(row) : null, { kind: "policyGuardSet", guard: String(event.args.guard), communityId: resolved.communityId });
  await saveSafe(context, next, event);
  await policyEvent(context, event, resolved.communityId, "adapter", "guard_set", String(event.args.guard));
});

ponder.on("TreasuryPolicyGuard:TimelockBound", async ({ event, context }) => {
  const communityId = await guardCommunity(context, event);
  if (communityId === null) return;
  const row = await findRow(context.db, treasurySafe, communityId as unknown as string);
  if (row) await saveSafe(context, reduceSafe(rowToSafe(row), { kind: "timelockBound", timelock: String(event.args.timelock) }), event);
  await policyEvent(context, event, communityId, "guard", "timelock_bound", String(event.args.timelock));
});

ponder.on("TreasuryPolicyGuard:AllowedModuleSet", async ({ event, context }) => {
  const communityId = await guardCommunity(context, event);
  if (communityId === null) return;
  await policyEvent(context, event, communityId, "guard", event.args.allowed ? "module_allowed" : "module_disallowed", String(event.args.module));
});

ponder.on("TreasuryPolicyGuard:SpendExecuted", async ({ event, context }) => {
  const communityId = await guardCommunity(context, event);
  if (communityId === null) return;
  const token = String(event.args.token).toLowerCase();
  const values = {
    kind: "limited",
    amount: BigInt(event.args.amount),
    windowSpent: BigInt(event.args.windowSpent),
    windowCap: BigInt(event.args.windowCap),
  };
  await context.db
    .insert(treasurySpends)
    .values({
      id: buildSpendId(String(event.transaction.hash), token),
      communityId,
      token,
      txHash: String(event.transaction.hash),
      blockNumber: BigInt(event.block.number),
      at: toDate(BigInt(event.block.timestamp)),
      ...values,
    })
    .onConflictDoUpdate(values);
});

ponder.on("TreasuryPolicyGuard:TreasuryPaused", async ({ event, context }) => {
  const communityId = await guardCommunity(context, event);
  if (communityId === null) return;
  const next = reduceTreasuryPause(null, { kind: "paused", by: String(event.args.by), until: BigInt(event.args.until) });
  const values = { paused: next.paused, pausedUntil: next.until, by: next.by, updatedAtBlock: BigInt(event.block.number), updatedAt: toDate(BigInt(event.block.timestamp)) };
  await context.db.insert(treasuryPauses).values({ communityId, ...values }).onConflictDoUpdate(values);
  await policyEvent(context, event, communityId, "guard", "paused", String(event.args.by), String(event.args.until));
});

ponder.on("TreasuryPolicyGuard:TreasuryUnpaused", async ({ event, context }) => {
  const communityId = await guardCommunity(context, event);
  if (communityId === null) return;
  const next = reduceTreasuryPause(null, { kind: "unpaused", by: String(event.args.by) });
  const values = { paused: next.paused, pausedUntil: next.until, by: next.by, updatedAtBlock: BigInt(event.block.number), updatedAt: toDate(BigInt(event.block.timestamp)) };
  await context.db.insert(treasuryPauses).values({ communityId, ...values }).onConflictDoUpdate(values);
  await policyEvent(context, event, communityId, "guard", "unpaused", String(event.args.by));
});

const applyAdminOp = async (
  event: any,
  context: any,
  build: (communityId: number) => Parameters<typeof reduceAdminOp>[1],
  kind: string
) => {
  const communityId = await guardCommunity(context, event);
  if (communityId === null) return;
  const opHash = String(event.args.opHash);
  const id = buildAdminOpId(communityId, opHash);
  const row = await findRow(context.db, treasuryAdminOps, id);
  const current: AdminOpState | null = row ? { communityId, opHash: row.opHash, status: row.status, eta: row.eta } : null;
  const event_ = build(communityId);
  if (!current && event_.kind !== "announced") return; // announced before the start block
  const next = reduceAdminOp(current, event_);
  const at = toDate(BigInt(event.block.timestamp));
  const values = { status: next.status, eta: next.eta, updatedAt: at, updatedTxHash: String(event.transaction.hash) };
  await context.db
    .insert(treasuryAdminOps)
    .values({ id, communityId, opHash: next.opHash, announcedAt: at, ...values })
    .onConflictDoUpdate(event_.kind === "announced" ? { ...values, announcedAt: at } : values);
  await policyEvent(context, event, communityId, "guard", kind, opHash, next.eta.toString());
};

ponder.on("TreasuryPolicyGuard:AdminOpAnnounced", ({ event, context }) =>
  applyAdminOp(event, context, (communityId) => ({ kind: "announced", communityId, opHash: String(event.args.opHash), eta: BigInt(event.args.eta) }), "admin_op_announced")
);
ponder.on("TreasuryPolicyGuard:AdminOpCancelled", ({ event, context }) => applyAdminOp(event, context, () => ({ kind: "cancelled" }), "admin_op_cancelled"));
ponder.on("TreasuryPolicyGuard:AdminOpExecuted", ({ event, context }) => applyAdminOp(event, context, () => ({ kind: "executed" }), "admin_op_executed"));

// --- API ------------------------------------------------------------------------------------------------------------

const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000));

ponder.get("/communities/:communityId/treasury/activity", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const [inflows, spends, adminOps, policyChanges] = await Promise.all([
    c.db.select().from(treasuryInflows).where(eq(treasuryInflows.communityId, communityId)).orderBy(desc(treasuryInflows.blockNumber)),
    c.db.select().from(treasurySpends).where(eq(treasurySpends.communityId, communityId)).orderBy(desc(treasurySpends.blockNumber)),
    c.db.select().from(treasuryAdminOps).where(eq(treasuryAdminOps.communityId, communityId)).orderBy(desc(treasuryAdminOps.updatedAt)),
    c.db.select().from(treasuryPolicyEvents).where(eq(treasuryPolicyEvents.communityId, communityId)).orderBy(desc(treasuryPolicyEvents.blockNumber)),
  ]);
  // One chronological feed so the page shows inflows, spends, admin ops and policy changes together.
  const feed = [
    ...inflows.map((r) => ({ type: "inflow" as const, at: r.at, blockNumber: r.blockNumber, ...r })),
    ...spends.map((r) => ({ type: "spend" as const, at: r.at, blockNumber: r.blockNumber, ...r })),
    ...adminOps.map((r) => ({ type: "admin_op" as const, at: r.updatedAt, blockNumber: 0n, ...r })),
    ...policyChanges.map((r) => ({ type: "policy_change" as const, at: r.at, blockNumber: r.blockNumber, ...r })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  return c.json(serialize({ communityId, total: feed.length, items: feed.slice(offset, offset + limit), nextOffset: offset + Math.min(limit, Math.max(feed.length - offset, 0)) }));
});

ponder.get("/communities/:communityId/treasury/policy", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const [policies, spends] = await Promise.all([
    c.db.select().from(treasuryPolicies).where(eq(treasuryPolicies.communityId, communityId)),
    c.db.select().from(treasurySpends).where(and(eq(treasurySpends.communityId, communityId), eq(treasurySpends.kind, "limited"))),
  ]);
  const limits = deriveLimits(
    policies as Array<{ kind: string; target: string; value: bigint }>,
    spends.map((r) => ({ token: r.token ?? "", windowSpent: r.windowSpent, windowCap: r.windowCap, at: Number(r.blockNumber) }))
  );
  return c.json(serialize({ communityId, policies: groupPolicies(policies as PolicyRow[]), limits: limits.mode === "off" ? "off" : limits.tokens }));
});

/** Used by the /treasury endpoint: the custody, pause and limits facts of one community. */
export async function buildTreasuryView(reader: any, communityId: number) {
  const [safes, pauses, policies, spends] = await Promise.all([
    reader.select().from(treasurySafe).where(eq(treasurySafe.communityId, communityId)).limit(1),
    reader.select().from(treasuryPauses).where(eq(treasuryPauses.communityId, communityId)).limit(1),
    reader.select().from(treasuryPolicies).where(eq(treasuryPolicies.communityId, communityId)),
    reader.select().from(treasurySpends).where(and(eq(treasurySpends.communityId, communityId), eq(treasurySpends.kind, "limited"))),
  ]);
  const safe = safes[0];
  const pause = pauses[0];
  const limits = deriveLimits(
    policies as LimitPolicy[],
    (spends as Array<{ token: string | null; windowSpent: bigint | null; windowCap: bigint | null; blockNumber: bigint }>).map((r) => ({
      token: r.token ?? "",
      windowSpent: r.windowSpent,
      windowCap: r.windowCap,
      at: Number(r.blockNumber),
    }))
  );
  return {
    safe: safe
      ? {
          address: safe.safe,
          guard: safe.guard,
          moduleGuard: safe.moduleGuard,
          policyGuard: safe.policyGuard,
          timelock: safe.timelock,
          owners: JSON.parse(safe.owners) as string[],
          threshold: safe.threshold,
          guardInstalled: safe.guardInstalled,
          modules: JSON.parse(safe.modules) as string[],
        }
      : null,
    paused: pause ? { paused: isPausedAt({ paused: pause.paused, until: pause.pausedUntil, by: pause.by }, nowSeconds()), pausedUntil: pause.pausedUntil, by: pause.by } : { paused: false, pausedUntil: 0n, by: null },
    limits: limits.mode === "off" ? "off" : limits.tokens,
  };
}
