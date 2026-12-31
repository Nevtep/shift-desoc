import { and, count, desc, eq, inArray } from "@ponder/core";
import { ponder } from "../ponder";
import { parseAbi } from "viem";

import {
  paramChanges,
  treasuryAdminOps,
  treasuryInflows,
  treasuryPauses,
  treasuryPolicies,
  treasuryPolicyEvents,
  treasurySafe,
  treasurySafeAddresses,
  emitterMappingActive,
  treasurySpends,
} from "../../ponder.schema";
import { checkPendingOfCommunity, checkPendingOfEmitter } from "../discovery/registration";
import { writeUnmappedEmitterTelemetry } from "../discovery/unmapped-emitter-telemetry";
import { parseCommunityId, parsePage, serialize, toDate } from "./api-utils";
import { recordTreasuryInflow } from "./safe-inflows";
import {
  GUARD_STORAGE_SLOT,
  MODULE_GUARD_STORAGE_SLOT,
  buildAdminOpId,
  buildSpendId,
  deriveLimits,
  isPausedAt,
  normalizeWindowCap,
  reduceAdminOp,
  reduceSafe,
  reduceTreasuryPause,
  type AdminOpState,
  type LimitPolicy,
  type ParamPoint,
  WINDOW_BPS_KEY,
  WINDOW_SECONDS_KEY,
  windowAbsParamKey,
  type SafeEvent,
  type SafeState,
} from "./safe-treasury";
import { groupPolicies, type PolicyRow } from "./treasury";
import { isContractRefusal } from "../rpc/contract-refusal";
import { findRow } from "../store/find-row";
import { resolveExpectedModule } from "./treasury-resolve";

const safeReadAbi = parseAbi([
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)",
]);
const SENTINEL = "0x0000000000000000000000000000000000000001";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** An address stored in a bytes32 storage word; the zero word means "not set". */
const addressFromSlot = (word: string | undefined | null): string | null => {
  if (!word) return null;
  const address = `0x${word.replace(/^0x/, "").slice(-40).padStart(40, "0")}`;
  return address === ZERO_ADDRESS ? null : address.toLowerCase();
};

const readEnabledModules = async (context: any, safe: string): Promise<string[]> => {
  const modules: string[] = [];
  let start = SENTINEL;
  for (let page = 0; page < 20; page += 1) {
    const [list, next] = (await context.client.readContract({ abi: safeReadAbi, address: safe, functionName: "getModulesPaginated", args: [start, 50n] })) as readonly [readonly string[], string];
    modules.push(...list.map((m) => m.toLowerCase()));
    if (!next || next.toLowerCase() === SENTINEL || next.toLowerCase() === ZERO_ADDRESS) break;
    start = next;
  }
  return modules;
};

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

/** `treasury_safe` is keyed by communityId (not `id`), so it cannot go through `findRow`. */
const loadSafeRow = (db: any, communityId: number) => db.find(treasurySafe, { communityId }) as Promise<any | null>;

const where = (event: any) => ({
  txHash: String(event.transaction.hash),
  blockNumber: BigInt(event.block.number),
  logIndex: Number(event.log.logIndex),
  at: toDate(BigInt(event.block.timestamp)),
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
  if (!state.safe) return;
  // Any community can register the Safe of another one: it stays with the first while it is registered there
  const safe = state.safe.toLowerCase();
  const active = await context.db.find(emitterMappingActive, { emitterAddress: safe });
  if (active && active.communityId !== state.communityId) return;
  await context.db.insert(treasurySafeAddresses).values({ safe, communityId: state.communityId }).onConflictDoUpdate({ communityId: state.communityId });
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
  const w = where(event);
  await context.db
    .insert(treasuryPolicyEvents)
    .values({
      id: `${w.txHash}:${w.logIndex}`,
      communityId,
      source,
      kind,
      target: target ? target.toLowerCase() : null,
      value: value ?? null,
      ...w,
    })
    .onConflictDoNothing();
};

/** Called from the CommunityRegistry `ModuleAddressUpdated(treasuryVault)` handler: the Safe was registered. */
export async function projectTreasurySafeRegistered(context: any, event: any, input: { communityId: number; safe: string }) {
  // The Safe is set up before the registry learns about it, so SafeSetup is never mapped to the community: read the facts
  // it carried (owners and threshold) on chain. Only "this is not a Safe" answers are tolerated; any transport error is
  // rethrown so Ponder retries the block instead of recording a Safe with no owners.
  const code = await context.client.getCode({ address: input.safe });
  if (!code || code === "0x") {
    console.warn("[indexer][treasury-safe] treasuryVault has no code (not a Safe), skipped", { communityId: input.communityId, safe: input.safe });
    return;
  }
  let owners: string[];
  let threshold: bigint;
  let modules: string[];
  let guard: string | null;
  let moduleGuard: string | null;
  try {
    const [o, th] = await Promise.all([
      context.client.readContract({ abi: safeReadAbi, address: input.safe, functionName: "getOwners" }),
      context.client.readContract({ abi: safeReadAbi, address: input.safe, functionName: "getThreshold" }),
    ]);
    owners = [...(o as readonly string[])];
    threshold = BigInt(th as bigint);
    // The wizard installs the guards and enables modules BEFORE the registry maps the Safe, so those Safe events have no
    // emitter mapping: snapshot the current slots and modules from the Safe itself instead of relying on past events.
    const [g, mg] = await Promise.all([
      context.client.getStorageAt({ address: input.safe, slot: GUARD_STORAGE_SLOT }),
      context.client.getStorageAt({ address: input.safe, slot: MODULE_GUARD_STORAGE_SLOT }),
    ]);
    guard = addressFromSlot(g);
    moduleGuard = addressFromSlot(mg);
    modules = await readEnabledModules(context, input.safe);
  } catch (error) {
    if (!isContractRefusal(error)) throw error;
    console.warn("[indexer][treasury-safe] treasuryVault does not implement the Safe getters, skipped", { communityId: input.communityId, safe: input.safe });
    return;
  }
  const row = await loadSafeRow(context.db, input.communityId);
  const next = reduceSafe(row ? rowToSafe(row) : null, { kind: "registered", communityId: input.communityId, safe: input.safe, owners, threshold, guard, moduleGuard, modules });
  await saveSafe(context, next, event);
  await policyEvent(context, event, input.communityId, "safe", "registered", input.safe, threshold.toString());
}

const applySafe = async (event: any, context: any, build: SafeEvent, kind: string, target?: string, value?: string) => {
  const resolved = await resolveExpectedModule(context, event, "Safe");
  if (!resolved) return;
  const row = await loadSafeRow(context.db, resolved.communityId);
  if (!row) return;
  await saveSafe(context, reduceSafe(rowToSafe(row), build), event);
  await policyEvent(context, event, resolved.communityId, "safe", kind, target, value);
};

/** A Safe event that changes no tracked state but belongs in the custody history. */
const noteSafe = async (event: any, context: any, kind: string, target?: string, value?: string) => {
  const resolved = await resolveExpectedModule(context, event, "Safe");
  if (!resolved) return;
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
ponder.on("Safe:ChangedGuard", async ({ event, context }) => {
  await applySafe(event, context, { kind: "guardChanged", guard: String(event.args.guard) }, "guard_changed", String(event.args.guard));
  await checkPendingOfEmitter(context, event); // the guard may prove a registration of the Safe that waited (SHI-359)
});
ponder.on("Safe:ChangedModuleGuard", ({ event, context }) =>
  applySafe(event, context, { kind: "moduleGuardChanged", moduleGuard: String(event.args.moduleGuard) }, "module_guard_changed", String(event.args.moduleGuard))
);
ponder.on("Safe:EnabledModule", ({ event, context }) =>
  applySafe(event, context, { kind: "moduleEnabled", module: String(event.args.module) }, "module_enabled", String(event.args.module))
);
ponder.on("Safe:DisabledModule", ({ event, context }) =>
  applySafe(event, context, { kind: "moduleDisabled", module: String(event.args.module) }, "module_disabled", String(event.args.module))
);
ponder.on("Safe:ChangedFallbackHandler", ({ event, context }) =>
  noteSafe(event, context, "fallback_handler_changed", String(event.args.handler))
);
ponder.on("Safe:ApproveHash", ({ event, context }) =>
  noteSafe(event, context, "hash_approved", String(event.args.owner), String(event.args.approvedHash))
);

// A Safe transaction (owner-signed or module-initiated) ran. Tokens that left it are shown by the guard (limits on) or
// the token transfer handler; this row proves that something executed even when the token is not indexed (limits are off
// by default, so there is no SpendExecuted).
const execution = async (event: any, context: any, kind: string, module?: string) => {
  const resolved = await resolveExpectedModule(context, event, "Safe");
  if (!resolved) return;
  const w = where(event);
  await context.db
    .insert(treasurySpends)
    .values({
      id: `${w.txHash.toLowerCase()}:execution:${w.logIndex}`,
      communityId: resolved.communityId,
      kind: "execution",
      token: null,
      amount: null,
      windowSpent: null,
      windowCap: null,
      ...w,
    })
    .onConflictDoNothing();
  await policyEvent(context, event, resolved.communityId, "safe", kind, module ?? null, null);
};
ponder.on("Safe:ExecutionSuccess", ({ event, context }) => execution(event, context, "execution_success"));
ponder.on("Safe:ExecutionFailure", ({ event, context }) => execution(event, context, "execution_failure"));
ponder.on("Safe:ExecutionFromModuleSuccess", ({ event, context }) => execution(event, context, "module_execution_success", String(event.args.module)));
ponder.on("Safe:ExecutionFromModuleFailure", ({ event, context }) => execution(event, context, "module_execution_failure", String(event.args.module)));

ponder.on("Safe:SafeReceived", async ({ event, context }) => {
  const resolved = await resolveExpectedModule(context, event, "Safe");
  if (!resolved) return;
  await recordTreasuryInflow(context, event, {
    communityId: resolved.communityId,
    kind: "native",
    token: null,
    amount: BigInt(event.args.value),
    from: String(event.args.sender),
    to: String(event.log.address),
  });
});

// Tracked tokens (TREASURY_TRACKED_TOKENS, e.g. the store's USDC). The log does not name a community, so the Safe decides:
// only a transfer into or out of an address registered as some community's treasury Safe is booked.
ponder.on("TrackedToken:Transfer", async ({ event, context }) => {
  const amount = BigInt(event.args.value);
  if (amount <= 0n) return;
  const to = String(event.args.to).toLowerCase();
  const from = String(event.args.from).toLowerCase();
  if (to === from) return;
  // Primary-key lookup (cached by Ponder), not a mapping-window scan: most recipients have nothing to do with Shift.
  // `recordTreasuryInflow` still requires `to` to be the community's CURRENT Safe.
  const community = await context.db.find(treasurySafeAddresses, { safe: to });
  if (community) {
    await recordTreasuryInflow(context, event, {
      communityId: community.communityId,
      kind: "token_transfer",
      token: String(event.log.address),
      amount,
      from,
      to,
    });
    return;
  }
  // A transfer out of a community Safe (the store's USDC is tracked like any other token). Limits are off by default,
  // so no SpendExecuted: record the outflow without a window. The guard's row, when it exists for the same movement,
  // replaces this one.
  const source = await context.db.find(treasurySafeAddresses, { safe: from });
  if (!source) return;
  const token = String(event.log.address).toLowerCase();
  await context.db
    .insert(treasurySpends)
    .values({
      id: buildSpendId(source.communityId, String(event.transaction.hash), token, amount),
      communityId: source.communityId,
      kind: "token_transfer",
      token,
      amount,
      windowSpent: null,
      windowCap: null,
      ...where(event),
    })
    .onConflictDoNothing();
});

// --- guard events ---------------------------------------------------------------------------------------------------

/**
 * Guard events are accepted only from the guard the community's adapter announced (the contract has no fixed address and
 * the ABI is indexed on any emitter). A rejected event leaves unmapped-emitter telemetry: it is either spam, or a guard
 * event that preceded `GuardSet` and was dropped.
 */
const guardCommunity = async (context: any, event: any, eventName: string): Promise<number | null> => {
  const communityId = Number(event.args.communityId);
  const emitter = String(event.log.address).toLowerCase();
  if (Number.isInteger(communityId) && communityId > 0) {
    const row = await loadSafeRow(context.db, communityId);
    if (row?.policyGuard && row.policyGuard === emitter) return communityId;
  }
  const w = where(event);
  await writeUnmappedEmitterTelemetry({
    db: context.db,
    chainId: Number(context.network?.chainId ?? 0),
    emitterAddress: emitter,
    moduleKeyHint: "TREASURY_POLICY_GUARD",
    eventName: `TreasuryPolicyGuard:${eventName}`,
    blockNumber: w.blockNumber,
    txHash: w.txHash,
    logIndex: w.logIndex,
    timestamp: w.at,
  });
  return null;
};

ponder.on("TreasuryAdapter:GuardSet", async ({ event, context }) => {
  const resolved = await resolveExpectedModule(context, event, "TreasuryAdapter");
  if (!resolved) return;
  checkPendingOfCommunity(context, event, resolved.communityId); // the Safe of the community may be proven now (SHI-359)
  const row = await loadSafeRow(context.db, resolved.communityId);
  const next = reduceSafe(row ? rowToSafe(row) : null, { kind: "policyGuardSet", guard: String(event.args.guard), communityId: resolved.communityId });
  await saveSafe(context, next, event);
  await policyEvent(context, event, resolved.communityId, "adapter", "guard_set", String(event.args.guard));
});

ponder.on("TreasuryPolicyGuard:TimelockBound", async ({ event, context }) => {
  const communityId = await guardCommunity(context, event, "TimelockBound");
  if (communityId === null) return;
  const row = await loadSafeRow(context.db, communityId);
  if (row) await saveSafe(context, reduceSafe(rowToSafe(row), { kind: "timelockBound", timelock: String(event.args.timelock) }), event);
  await policyEvent(context, event, communityId, "guard", "timelock_bound", String(event.args.timelock));
});

ponder.on("TreasuryPolicyGuard:AllowedModuleSet", async ({ event, context }) => {
  const communityId = await guardCommunity(context, event, "AllowedModuleSet");
  if (communityId === null) return;
  await policyEvent(context, event, communityId, "guard", event.args.allowed ? "module_allowed" : "module_disallowed", String(event.args.module));
});

ponder.on("TreasuryPolicyGuard:SpendExecuted", async ({ event, context }) => {
  const communityId = await guardCommunity(context, event, "SpendExecuted");
  if (communityId === null) return;
  const token = String(event.args.token).toLowerCase();
  const amount = BigInt(event.args.amount);
  // The guard reports (amount, 0, 0) when no limit applies to the token: that is a plain transfer, not a limited one.
  const cap = normalizeWindowCap(BigInt(event.args.windowCap));
  const values =
    cap === null
      ? { kind: "token_transfer", amount, windowSpent: null, windowCap: null }
      : { kind: "limited", amount, windowSpent: BigInt(event.args.windowSpent), windowCap: cap };
  await context.db
    .insert(treasurySpends)
    .values({ id: buildSpendId(communityId, String(event.transaction.hash), token, amount), communityId, token, ...where(event), ...values })
    .onConflictDoUpdate(values);
});

const savePause = async (context: any, event: any, communityId: number, next: ReturnType<typeof reduceTreasuryPause>, kind: string, value: string | null) => {
  const values = { paused: next.paused, pausedUntil: next.until, by: next.by, updatedAtBlock: BigInt(event.block.number), updatedAt: toDate(BigInt(event.block.timestamp)) };
  await context.db.insert(treasuryPauses).values({ communityId, ...values }).onConflictDoUpdate(values);
  await policyEvent(context, event, communityId, "guard", kind, next.by, value);
};

ponder.on("TreasuryPolicyGuard:TreasuryPaused", async ({ event, context }) => {
  const communityId = await guardCommunity(context, event, "TreasuryPaused");
  if (communityId === null) return;
  const until = BigInt(event.args.until);
  await savePause(context, event, communityId, reduceTreasuryPause(null, { kind: "paused", by: String(event.args.by), until }), "paused", until.toString());
});

ponder.on("TreasuryPolicyGuard:TreasuryUnpaused", async ({ event, context }) => {
  const communityId = await guardCommunity(context, event, "TreasuryUnpaused");
  if (communityId === null) return;
  await savePause(context, event, communityId, reduceTreasuryPause(null, { kind: "unpaused", by: String(event.args.by) }), "unpaused", null);
});

const applyAdminOp = async (
  event: any,
  context: any,
  eventName: string,
  kind: string,
  build: (communityId: number) => Parameters<typeof reduceAdminOp>[1]
) => {
  const communityId = await guardCommunity(context, event, eventName);
  if (communityId === null) return;
  const opHash = String(event.args.opHash);
  const id = buildAdminOpId(communityId, opHash);
  const row = await findRow(context.db, treasuryAdminOps, id);
  const current: AdminOpState | null = row ? { communityId, opHash: row.opHash, status: row.status, eta: row.eta } : null;
  const op = build(communityId);
  if (!current && op.kind !== "announced") return; // announced before the start block
  const next = reduceAdminOp(current, op);
  const w = where(event);
  const values = { status: next.status, eta: next.eta, updatedAt: w.at, updatedAtBlock: w.blockNumber, updatedLogIndex: w.logIndex, updatedTxHash: w.txHash };
  await context.db.insert(treasuryAdminOps).values({ id, communityId, opHash: next.opHash, announcedAt: w.at, ...values }).onConflictDoUpdate(values);
  await policyEvent(context, event, communityId, "guard", kind, opHash, next.eta.toString());
};

ponder.on("TreasuryPolicyGuard:AdminOpAnnounced", ({ event, context }) =>
  applyAdminOp(event, context, "AdminOpAnnounced", "admin_op_announced", (communityId) => ({ kind: "announced", communityId, opHash: String(event.args.opHash), eta: BigInt(event.args.eta) }))
);
ponder.on("TreasuryPolicyGuard:AdminOpCancelled", ({ event, context }) =>
  applyAdminOp(event, context, "AdminOpCancelled", "admin_op_cancelled", () => ({ kind: "cancelled" }))
);
ponder.on("TreasuryPolicyGuard:AdminOpExecuted", ({ event, context }) =>
  applyAdminOp(event, context, "AdminOpExecuted", "admin_op_executed", () => ({ kind: "executed" }))
);

// --- API ------------------------------------------------------------------------------------------------------------

const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000));

/** Window params of one community that decide whether (and for which tokens) the guard enforces a window. */
const loadWindowParams = async (reader: any, communityId: number, tokens: string[]) => {
  const keys = [WINDOW_BPS_KEY, WINDOW_SECONDS_KEY, ...tokens.map((t) => windowAbsParamKey(t))].map((k) => k.toLowerCase());
  return (await reader
    .select()
    .from(paramChanges)
    .where(and(eq(paramChanges.communityId, communityId), inArray(paramChanges.paramKey, keys)))
    .orderBy(desc(paramChanges.blockNumber), desc(paramChanges.id))) as ParamPoint[];
};

/** Stable shape for the spend-limit state, derived from ParamController and adapter state (see `deriveLimits`). */
const limitsView = (policies: LimitPolicy[], spends: Array<{ token: string | null; windowSpent: bigint | null; windowCap: bigint | null; blockNumber: bigint; logIndex: number }>, params: ParamPoint[]) =>
  deriveLimits(
    policies,
    spends.map((r) => ({ token: r.token ?? "", windowSpent: r.windowSpent, windowCap: r.windowCap, at: Number(r.blockNumber) * 1_000_000 + r.logIndex })),
    params
  );

const allowedTokens = (policies: LimitPolicy[]) => policies.filter((p) => p.kind === "token" && p.value > 0n).map((p) => p.target);

const byChainOrder = (a: { blockNumber: bigint; logIndex: number; id: string }, b: { blockNumber: bigint; logIndex: number; id: string }) =>
  a.blockNumber !== b.blockNumber ? (a.blockNumber > b.blockNumber ? -1 : 1) : a.logIndex !== b.logIndex ? b.logIndex - a.logIndex : b.id.localeCompare(a.id);

ponder.get("/communities/:communityId/treasury/activity", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const take = offset + limit; // each source is cut in SQL at the page end; the merge below never sees more than 4 x take rows
  const [inflows, spends, adminOps, policyChanges, c1, c2, c3, c4] = await Promise.all([
    c.db.select().from(treasuryInflows).where(eq(treasuryInflows.communityId, communityId)).orderBy(desc(treasuryInflows.blockNumber), desc(treasuryInflows.logIndex), desc(treasuryInflows.id)).limit(take),
    c.db.select().from(treasurySpends).where(eq(treasurySpends.communityId, communityId)).orderBy(desc(treasurySpends.blockNumber), desc(treasurySpends.logIndex), desc(treasurySpends.id)).limit(take),
    c.db.select().from(treasuryAdminOps).where(eq(treasuryAdminOps.communityId, communityId)).orderBy(desc(treasuryAdminOps.updatedAtBlock), desc(treasuryAdminOps.updatedLogIndex), desc(treasuryAdminOps.id)).limit(take),
    c.db.select().from(treasuryPolicyEvents).where(eq(treasuryPolicyEvents.communityId, communityId)).orderBy(desc(treasuryPolicyEvents.blockNumber), desc(treasuryPolicyEvents.logIndex), desc(treasuryPolicyEvents.id)).limit(take),
    c.db.select({ n: count() }).from(treasuryInflows).where(eq(treasuryInflows.communityId, communityId)),
    c.db.select({ n: count() }).from(treasurySpends).where(eq(treasurySpends.communityId, communityId)),
    c.db.select({ n: count() }).from(treasuryAdminOps).where(eq(treasuryAdminOps.communityId, communityId)),
    c.db.select({ n: count() }).from(treasuryPolicyEvents).where(eq(treasuryPolicyEvents.communityId, communityId)),
  ]);
  const feed = [
    ...inflows.map((r) => ({ type: "inflow" as const, ...r })),
    ...spends.map((r) => ({ type: "spend" as const, ...r })),
    ...adminOps.map((r) => ({ type: "admin_op" as const, ...r, blockNumber: r.updatedAtBlock, logIndex: r.updatedLogIndex })),
    ...policyChanges.map((r) => ({ type: "policy_change" as const, ...r })),
  ].sort(byChainOrder);
  const total = Number(c1[0]?.n ?? 0) + Number(c2[0]?.n ?? 0) + Number(c3[0]?.n ?? 0) + Number(c4[0]?.n ?? 0);
  const items = feed.slice(offset, offset + limit);
  return c.json(serialize({ communityId, total, items, nextOffset: offset + items.length }));
});

ponder.get("/communities/:communityId/treasury/policy", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const [policies, spends] = await Promise.all([
    c.db.select().from(treasuryPolicies).where(eq(treasuryPolicies.communityId, communityId)),
    c.db.select().from(treasurySpends).where(and(eq(treasurySpends.communityId, communityId), eq(treasurySpends.kind, "limited"))),
  ]);
  const params = await loadWindowParams(c.db, communityId, allowedTokens(policies as LimitPolicy[]));
  return c.json(serialize({ communityId, policies: groupPolicies(policies as PolicyRow[]), limits: limitsView(policies as LimitPolicy[], spends, params) }));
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
  const params = await loadWindowParams(reader, communityId, allowedTokens(policies as LimitPolicy[]));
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
    paused: pause
      ? { paused: isPausedAt({ paused: pause.paused, until: pause.pausedUntil, by: pause.by }, nowSeconds()), pausedUntil: pause.pausedUntil, by: pause.by }
      : { paused: false, pausedUntil: 0n, by: null },
    limits: limitsView(policies as LimitPolicy[], spends, params),
  };
}
