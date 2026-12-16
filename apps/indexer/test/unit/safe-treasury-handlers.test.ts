import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  emitterMappingActive,
  revenueEvents,
  treasuryAdminOps,
  treasuryInflows,
  treasuryPauses,
  treasurySafe,
  treasurySafeAddresses,
  treasurySpends,
  treasuryPolicyEvents,
  unmappedEmitterAlerts,
} from "../../ponder.schema";
import { clearInvestmentTokenCache } from "../../src/economy/investment-token";
import { GUARD_STORAGE_SLOT, MODULE_GUARD_STORAGE_SLOT, deriveLimits } from "../../src/economy/safe-treasury";
import { emit, registry } from "../support/ponder-stub";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";

import "../../src/economy/safe-treasury-handlers";
import "../../src/economy/treasury-handlers";
import "../../src/economy/revenue-handlers";
import "../../src/economy/cohort-handlers";
import "../../src/economy/capital-plan-handlers";
import { projectTreasurySafeRegistered } from "../../src/economy/safe-treasury-handlers";

const SAFE = "0x5af0000000000000000000000000000000000001";
const GUARD = "0x9a4d000000000000000000000000000000000002";
const TOKEN = "0x70c0000000000000000000000000000000000003";
const OTHER_TOKEN = "0x70c0000000000000000000000000000000000004";
const INVESTMENT_TOKEN = "0x1170000000000000000000000000000000000005";
const MANAGER = "0xc0a0000000000000000000000000000000000006";
const ROUTER = "0xe0e0000000000000000000000000000000000007";
const ALICE = "0xa11ce00000000000000000000000000000000008";
const TX = "0xabc0000000000000000000000000000000000000000000000000000000000001";

let db: any;
let client: any;
const context = () => ({ db, network: { chainId: 84532 }, client });

const seedSafeAddress = async () => {
  await db.insert(treasurySafeAddresses).values({ safe: SAFE, communityId: 1 });
  await db.insert(emitterMappingActive).values({ emitterAddress: SAFE, chainId: 84532, communityId: 1, moduleKey: "TREASURY_VAULT", activeFromBlock: 0n, activeFromLogIndex: 0, updatedAt: new Date(0) });
};
const seedSafe = (over: Record<string, unknown> = {}) =>
  db.insert(treasurySafe).values({
    communityId: 1,
    safe: SAFE,
    guard: null,
    moduleGuard: null,
    policyGuard: GUARD,
    timelock: null,
    owners: "[]",
    threshold: 0n,
    guardInstalled: false,
    modules: "[]",
    updatedAtBlock: 1n,
    updatedAt: new Date(0),
    ...over,
  });

beforeEach(async () => {
  clearInvestmentTokenCache();
  db = createFakeDb();
  client = { getCode: vi.fn().mockResolvedValue("0x6080"), readContract: vi.fn(), getStorageAt: vi.fn().mockResolvedValue("0x" + "0".repeat(64)) };
  db.__seedWindow({ emitterAddress: SAFE, communityId: 1, moduleKey: "TREASURY_VAULT" });
  db.__seedWindow({ emitterAddress: TOKEN, communityId: 1, moduleKey: "COMMUNITY_TOKEN" });
  db.__seedWindow({ emitterAddress: MANAGER, communityId: 1, moduleKey: "INVESTMENT_COHORT_MANAGER" });
  db.__seedWindow({ emitterAddress: ROUTER, communityId: 1, moduleKey: "REVENUE_ROUTER" });
  await seedSafe();
  await seedSafeAddress();
});

describe("guard events", () => {
  test("SpendExecuted with the limit OFF reports (amount, 0, 0): no window cap is stored and limits stay off", async () => {
    await emit("TreasuryPolicyGuard:SpendExecuted", fakeEvent({ communityId: 1n, token: TOKEN, amount: 50n, windowSpent: 0n, windowCap: 0n }, { emitter: GUARD }), context());
    const [row] = db.__rows(treasurySpends);
    expect(row.amount).toBe(50n);
    expect(row.windowCap).toBeNull();
    expect(row.windowSpent).toBeNull();
    expect(row.kind).not.toBe("limited");
    expect(deriveLimits([], db.__rows(treasurySpends).map((r: any) => ({ token: r.token, windowSpent: r.windowSpent, windowCap: r.windowCap, at: 1 }))).enabled).toBe(false);
  });

  test("deriveLimits ignores a zero window cap even if one slipped into storage", () => {
    expect(deriveLimits([], [{ token: TOKEN, windowSpent: 0n, windowCap: 0n, at: 1 }]).enabled).toBe(false);
  });

  test("SpendExecuted with a real cap upserts onto the transfer row of the same movement", async () => {
    await emit("CommunityToken:Transfer", fakeEvent({ from: SAFE, to: ALICE, value: 50n }, { emitter: TOKEN, logIndex: 3 }), context());
    await emit("TreasuryPolicyGuard:SpendExecuted", fakeEvent({ communityId: 1n, token: TOKEN, amount: 50n, windowSpent: 50n, windowCap: 500n }, { emitter: GUARD, logIndex: 4 }), context());
    const rows = db.__rows(treasurySpends);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "limited", windowSpent: 50n, windowCap: 500n });
  });

  test("two spends of the same token in one transaction are two rows", async () => {
    await emit("CommunityToken:Transfer", fakeEvent({ from: SAFE, to: ALICE, value: 50n }, { emitter: TOKEN, logIndex: 3 }), context());
    await emit("CommunityToken:Transfer", fakeEvent({ from: SAFE, to: ALICE, value: 70n }, { emitter: TOKEN, logIndex: 5 }), context());
    expect(db.__rows(treasurySpends).map((r: any) => r.amount).sort()).toEqual([50n, 70n]);
  });

  test("an event from an address that is not the community's announced guard is rejected and leaves telemetry", async () => {
    await emit("TreasuryPolicyGuard:TreasuryPaused", fakeEvent({ communityId: 1n, by: ALICE, until: 9_999_999_999n }, { emitter: "0xdead000000000000000000000000000000000009" }), context());
    expect(db.__rows(treasuryPauses)).toHaveLength(0);
    expect(db.__rows(unmappedEmitterAlerts)).toHaveLength(1);
    expect(db.__rows(unmappedEmitterAlerts)[0].eventName).toBe("TreasuryPolicyGuard:TreasuryPaused");
  });

  test("an event before GuardSet (no policy guard recorded) is rejected with telemetry", async () => {
    db = createFakeDb();
    await emit("TreasuryPolicyGuard:AdminOpAnnounced", fakeEvent({ communityId: 1n, opHash: "0x01", eta: 5n }, { emitter: GUARD }), context());
    expect(db.__rows(treasuryAdminOps)).toHaveLength(0);
    expect(db.__rows(unmappedEmitterAlerts)).toHaveLength(1);
  });

  test("admin op rows carry the block and log index of their latest change", async () => {
    await emit("TreasuryPolicyGuard:AdminOpAnnounced", fakeEvent({ communityId: 1n, opHash: "0x01", eta: 5n }, { emitter: GUARD, block: 120, logIndex: 2 }), context());
    const [op] = db.__rows(treasuryAdminOps);
    expect(op).toMatchObject({ status: "announced", updatedAtBlock: 120n, updatedLogIndex: 2 });
  });
});

describe("inflows from tokens outside the protocol (TREASURY_TRACKED_TOKENS)", () => {
  const USDC = "0x05dc000000000000000000000000000000000010";

  test("a tracked ERC-20 sent straight to the community Safe is an inflow of that community", async () => {
    await emit("TrackedToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 5_000_000n }, { emitter: USDC, logIndex: 4 }), context());
    const rows = db.__rows(treasuryInflows);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ communityId: 1, kind: "token_transfer", token: USDC, amount: 5_000_000n, from: ALICE, to: SAFE, logIndex: 4 });
  });

  test("a transfer to any address that is not a community Safe is ignored", async () => {
    await emit("TrackedToken:Transfer", fakeEvent({ from: ALICE, to: ROUTER, value: 5n }, { emitter: USDC }), context());
    await emit("TrackedToken:Transfer", fakeEvent({ from: ALICE, to: "0x00000000000000000000000000000000000000bb", value: 5n }, { emitter: USDC }), context());
    expect(db.__rows(treasuryInflows)).toHaveLength(0);
  });

  test("a transfer out of the Safe is not an inflow, and a zero amount is ignored", async () => {
    await emit("TrackedToken:Transfer", fakeEvent({ from: SAFE, to: ALICE, value: 5n }, { emitter: USDC }), context());
    await emit("TrackedToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 0n }, { emitter: USDC }), context());
    expect(db.__rows(treasuryInflows)).toHaveLength(0);
  });

  test("two equal transfers in one transaction are two rows (batched payout)", async () => {
    await emit("TrackedToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 7n }, { emitter: USDC, logIndex: 2 }), context());
    await emit("TrackedToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 7n }, { emitter: USDC, logIndex: 3 }), context());
    expect(db.__rows(treasuryInflows).map((r: any) => r.logIndex)).toEqual([2, 3]);
  });

  test("two equal movements explained by two protocol events are two relabelled rows, also after replay", async () => {
    const events = [
      ["CommunityToken:Transfer", fakeEvent({ from: ROUTER, to: SAFE, value: 40n }, { emitter: TOKEN, logIndex: 1 })],
      ["RevenueRouter:TreasuryWithdrawn", fakeEvent({ communityId: 1n, token: TOKEN, amount: 40n, to: SAFE }, { emitter: ROUTER, logIndex: 2 })],
      ["CommunityToken:Transfer", fakeEvent({ from: ROUTER, to: SAFE, value: 40n }, { emitter: TOKEN, logIndex: 3 })],
      ["RevenueRouter:TreasuryWithdrawn", fakeEvent({ communityId: 1n, token: TOKEN, amount: 40n, to: SAFE }, { emitter: ROUTER, logIndex: 4 })],
    ] as const;
    for (const [name, event] of events) await emit(name, event, context());
    const rows = () => db.__rows(treasuryInflows).map((r: any) => [r.kind, r.logIndex]);
    expect(rows()).toEqual([["revenue_share", 1], ["revenue_share", 3]]);
    for (const [name, event] of events) await emit(name, event, context());
    expect(rows()).toEqual([["revenue_share", 1], ["revenue_share", 3]]);
  });

  test("an unrelated recipient costs no mapping-window scan", async () => {
    const scan = vi.spyOn(db, "__getEmitterWindows");
    await emit("TrackedToken:Transfer", fakeEvent({ from: ALICE, to: ROUTER, value: 5n }, { emitter: USDC }), context());
    expect(scan).not.toHaveBeenCalled();
  });

  test("registering the Safe records its address so tracked transfers find the community", async () => {
    db = createFakeDb();
    client.readContract.mockImplementation(async ({ functionName }: any) =>
      functionName === "getOwners" ? [ALICE] : functionName === "getThreshold" ? 1n : [[], "0x0000000000000000000000000000000000000001"],
    );
    await projectTreasurySafeRegistered(context(), fakeEvent({}), { communityId: 1, safe: SAFE });
    // The same ModuleAddressUpdated handler then opens the active mapping.
    await db.insert(emitterMappingActive).values({ emitterAddress: SAFE, chainId: 84532, communityId: 1, moduleKey: "TREASURY_VAULT", activeFromBlock: 0n, activeFromLogIndex: 0, updatedAt: new Date(0) });
    await emit("TrackedToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 9n }, { emitter: USDC, logIndex: 1 }), context());
    expect(db.__rows(treasuryInflows)).toMatchObject([{ communityId: 1, amount: 9n }]);
  });

  test("a deposit into a retired Safe (treasuryVault replaced) is ignored", async () => {
    // What `applyModuleAddressUpdate` does to the old address; the custody row keeps it when the new vault is no Safe.
    await db.delete(emitterMappingActive, { emitterAddress: SAFE });
    await emit("TrackedToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 5n }, { emitter: USDC }), context());
    await emit("CommunityToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 5n }, { emitter: TOKEN }), context());
    expect(db.__rows(treasuryInflows)).toHaveLength(0);
  });

  test("an equal donation in the same transaction is not labelled as the revenue share", async () => {
    await emit("CommunityToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 40n }, { emitter: TOKEN, logIndex: 1 }), context());
    await emit("CommunityToken:Transfer", fakeEvent({ from: ROUTER, to: SAFE, value: 40n }, { emitter: TOKEN, logIndex: 2 }), context());
    await emit("RevenueRouter:TreasuryWithdrawn", fakeEvent({ communityId: 1n, token: TOKEN, amount: 40n, to: SAFE }, { emitter: ROUTER, logIndex: 3 }), context());
    expect(db.__rows(treasuryInflows).map((r: any) => [r.from, r.kind])).toEqual([[ALICE, "token_transfer"], [ROUTER, "revenue_share"]]);
  });

  test("a cause takes the nearest preceding transfer of the same sender", async () => {
    client.readContract.mockResolvedValue(TOKEN);
    await emit("CommunityToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 40n }, { emitter: TOKEN, logIndex: 1 }), context());
    await emit("CommunityToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 40n }, { emitter: TOKEN, logIndex: 2 }), context());
    await emit("InvestmentCohortManager:InvestorEntered", fakeEvent({ investor: ALICE, cohortId: 1n, tokenId: 1n, treasury: SAFE, amount: 40n }, { emitter: MANAGER, logIndex: 3 }), context());
    expect(db.__rows(treasuryInflows).map((r: any) => [r.logIndex, r.kind])).toEqual([[1, "token_transfer"], [2, "investor_entry"]]);
  });

  test("replaying the same log leaves one row", async () => {
    const ev = () => fakeEvent({ from: ALICE, to: SAFE, value: 7n }, { emitter: USDC, logIndex: 2 });
    await emit("TrackedToken:Transfer", ev(), context());
    await emit("TrackedToken:Transfer", ev(), context());
    expect(db.__rows(treasuryInflows)).toHaveLength(1);
  });
});

describe("inflows", () => {
  test("a community-token transfer into the Safe is an inflow; one from another module's token is not", async () => {
    db.__seedWindow({ emitterAddress: OTHER_TOKEN, communityId: 1, moduleKey: "MEMBERSHIP_TOKEN" });
    await emit("CommunityToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 10n }, { emitter: TOKEN, logIndex: 1 }), context());
    await emit("CommunityToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 99n }, { emitter: OTHER_TOKEN, logIndex: 2 }), context());
    const rows = db.__rows(treasuryInflows);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "token_transfer", token: TOKEN, amount: 10n, logIndex: 1 });
  });

  test("two transfers of one token in one transaction with different amounts are two inflows", async () => {
    await emit("CommunityToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 10n }, { emitter: TOKEN, logIndex: 1 }), context());
    await emit("CommunityToken:Transfer", fakeEvent({ from: ALICE, to: SAFE, value: 25n }, { emitter: TOKEN, logIndex: 2 }), context());
    expect(db.__rows(treasuryInflows)).toHaveLength(2);
  });

  test("TreasuryWithdrawn relabels the transfer of the same movement as revenue_share and is not counted twice", async () => {
    await emit("CommunityToken:Transfer", fakeEvent({ from: ROUTER, to: SAFE, value: 40n }, { emitter: TOKEN, logIndex: 1 }), context());
    await emit("RevenueRouter:TreasuryWithdrawn", fakeEvent({ communityId: 1n, token: TOKEN, amount: 40n, to: SAFE }, { emitter: ROUTER, logIndex: 2 }), context());
    const inflows = db.__rows(treasuryInflows);
    expect(inflows).toHaveLength(1);
    expect(inflows[0]).toMatchObject({ kind: "revenue_share", amount: 40n });
    const [rev] = db.__rows(revenueEvents);
    expect(rev.kind).toBe("withdrawn");
  });

  test("a withdrawal to an address that is not the community Safe is not a treasury inflow", async () => {
    await emit("RevenueRouter:TreasuryWithdrawn", fakeEvent({ communityId: 1n, token: TOKEN, amount: 40n, to: ALICE }, { emitter: ROUTER }), context());
    expect(db.__rows(treasuryInflows)).toHaveLength(0);
    expect(db.__rows(revenueEvents)).toHaveLength(1);
  });

  test("an investor entry carries the investment token read from the manager", async () => {
    client.readContract.mockResolvedValue(INVESTMENT_TOKEN);
    await emit("InvestmentCohortManager:InvestorEntered", fakeEvent({ investor: ALICE, cohortId: 1n, tokenId: 7n, treasury: SAFE, amount: 1000n }, { emitter: MANAGER }), context());
    expect(db.__rows(treasuryInflows)[0]).toMatchObject({ kind: "investor_entry", token: INVESTMENT_TOKEN, amount: 1000n });
  });

  test("a released tranche carries the investment token; a zero-total tranche records no inflow", async () => {
    client.readContract.mockResolvedValue(INVESTMENT_TOKEN);
    await emit("InvestmentCohortManager:TrancheReleased", fakeEvent({ planId: 1n, tranche: 0n, total: 0n, treasury: SAFE }, { emitter: MANAGER, logIndex: 1 }), context());
    expect(db.__rows(treasuryInflows)).toHaveLength(0);
    await emit("InvestmentCohortManager:TrancheReleased", fakeEvent({ planId: 1n, tranche: 1n, total: 300n, treasury: SAFE }, { emitter: MANAGER, logIndex: 2 }), context());
    expect(db.__rows(treasuryInflows)[0]).toMatchObject({ kind: "tranche_release", token: INVESTMENT_TOKEN, amount: 300n });
  });

  test("a failed investment token read is retried by Ponder, not swallowed", async () => {
    client.readContract.mockRejectedValue(new Error("HTTP request failed"));
    await expect(
      emit("InvestmentCohortManager:InvestorEntered", fakeEvent({ investor: ALICE, cohortId: 1n, tokenId: 7n, treasury: SAFE, amount: 1000n }, { emitter: MANAGER }), context())
    ).rejects.toThrow("HTTP request failed");
  });
});

describe("Safe custody", () => {
  const registered = (safe = SAFE) => fakeEvent({ communityId: 1n }, { emitter: "0x7e60000000000000000000000000000000000010" });

  test("registration records owners and threshold read on chain", async () => {
    db = createFakeDb();
    client.readContract.mockImplementation(async ({ functionName }: any) => (functionName === "getOwners" ? [ALICE] : functionName === "getModulesPaginated" ? [[], "0x0000000000000000000000000000000000000001"] : 2n));
    await projectTreasurySafeRegistered(context(), registered(), { communityId: 1, safe: SAFE });
    expect(db.__rows(treasurySafe)[0]).toMatchObject({ safe: SAFE, owners: JSON.stringify([ALICE]), threshold: 2n });
  });

  test("an address with no code (an EOA treasury) is not recorded as a Safe", async () => {
    db = createFakeDb();
    client.getCode.mockResolvedValue(undefined);
    await projectTreasurySafeRegistered(context(), registered(), { communityId: 1, safe: SAFE });
    expect(db.__rows(treasurySafe)).toHaveLength(0);
    expect(client.readContract).not.toHaveBeenCalled();
  });

  test("a contract that reverts getOwners (not a Safe) is not recorded", async () => {
    db = createFakeDb();
    const revert = Object.assign(new Error("reverted"), { name: "ContractFunctionExecutionError", cause: { name: "ContractFunctionRevertedError" } });
    client.readContract.mockRejectedValue(revert);
    await projectTreasurySafeRegistered(context(), registered(), { communityId: 1, safe: SAFE });
    expect(db.__rows(treasurySafe)).toHaveLength(0);
  });

  test("an RPC failure is rethrown so Ponder retries the block", async () => {
    db = createFakeDb();
    client.readContract.mockRejectedValue(new Error("HTTP request failed"));
    await expect(projectTreasurySafeRegistered(context(), registered(), { communityId: 1, safe: SAFE })).rejects.toThrow("HTTP request failed");
    expect(db.__rows(treasurySafe)).toHaveLength(0);
  });

  test("registration snapshots the guard slots and enabled modules from the Safe's storage (guards installed before the registry knew the Safe)", async () => {
    db = createFakeDb();
    const word = (a: string) => "0x" + "0".repeat(24) + a.slice(2).toLowerCase();
    client.getStorageAt = vi.fn().mockImplementation(async ({ slot }: any) => (slot === GUARD_STORAGE_SLOT ? word(GUARD) : slot === MODULE_GUARD_STORAGE_SLOT ? word(GUARD) : "0x" + "0".repeat(64)));
    client.readContract.mockImplementation(async ({ functionName }: any) =>
      functionName === "getOwners" ? [ALICE] : functionName === "getThreshold" ? 2n : [[OTHER_TOKEN], "0x0000000000000000000000000000000000000001"]
    );
    await seedSafe({ communityId: 1, safe: null, policyGuard: GUARD });
    await projectTreasurySafeRegistered(context(), registered(), { communityId: 1, safe: SAFE });
    expect(db.__rows(treasurySafe)[0]).toMatchObject({ guard: GUARD, moduleGuard: GUARD, guardInstalled: true, modules: JSON.stringify([OTHER_TOKEN]) });
  });

  test("an unset guard slot reads as no guard", async () => {
    db = createFakeDb();
    client.getStorageAt = vi.fn().mockResolvedValue("0x" + "0".repeat(64));
    client.readContract.mockImplementation(async ({ functionName }: any) =>
      functionName === "getOwners" ? [ALICE] : functionName === "getThreshold" ? 1n : [[], "0x0000000000000000000000000000000000000001"]
    );
    await projectTreasurySafeRegistered(context(), registered(), { communityId: 1, safe: SAFE });
    expect(db.__rows(treasurySafe)[0]).toMatchObject({ guard: null, moduleGuard: null, guardInstalled: false, modules: "[]" });
  });

  test("registering a different Safe drops the previous Safe's modules and guard slots", async () => {
    db = createFakeDb();
    await seedSafe({ modules: JSON.stringify([ALICE]), guard: GUARD, moduleGuard: GUARD, guardInstalled: true });
    const next = "0x5af0000000000000000000000000000000000099";
    client.readContract.mockImplementation(async ({ functionName }: any) => (functionName === "getOwners" ? [ALICE] : functionName === "getModulesPaginated" ? [[], "0x0000000000000000000000000000000000000001"] : 1n));
    await projectTreasurySafeRegistered(context(), registered(), { communityId: 1, safe: next });
    expect(db.__rows(treasurySafe)[0]).toMatchObject({ safe: next, modules: "[]", guard: null, moduleGuard: null, guardInstalled: false });
  });

  test("a module execution is projected as a Safe execution and a custody event", async () => {
    await emit("Safe:ExecutionFromModuleSuccess", fakeEvent({ module: ALICE }, { emitter: SAFE, logIndex: 4 }), context());
    await emit("Safe:ExecutionFromModuleFailure", fakeEvent({ module: ALICE }, { emitter: SAFE, logIndex: 6 }), context());
    expect(db.__rows(treasurySpends).filter((r: any) => r.kind === "execution")).toHaveLength(2);
    expect(db.__rows(treasuryPolicyEvents).map((r: any) => r.kind).sort()).toEqual(["module_execution_failure", "module_execution_success"]);
  });

  test("a fallback handler change and an approved hash are custody events", async () => {
    await emit("Safe:ChangedFallbackHandler", fakeEvent({ handler: ALICE }, { emitter: SAFE, logIndex: 1 }), context());
    await emit("Safe:ApproveHash", fakeEvent({ approvedHash: "0x" + "11".repeat(32), owner: ALICE }, { emitter: SAFE, logIndex: 2 }), context());
    expect(db.__rows(treasuryPolicyEvents).map((r: any) => r.kind).sort()).toEqual(["fallback_handler_changed", "hash_approved"]);
  });

  test("Safe events resolve only through the treasuryVault mapping", async () => {
    await emit("Safe:AddedOwner", fakeEvent({ owner: ALICE }, { emitter: TOKEN }), context());
    expect(db.__rows(treasuryPolicyEvents)).toHaveLength(0);
  });
});

describe("registration", () => {
  test("every handler of the treasury projection is registered once", () => {
    for (const name of ["TreasuryPolicyGuard:SpendExecuted", "Safe:ExecutionSuccess", "CommunityToken:Transfer", "TreasuryAdapter:GuardSet"]) {
      expect(registry.handlers.has(name)).toBe(true);
    }
  });
});

describe("TreasuryAdapter:PolicyUpdated", () => {
  test("records the history row with its log index", async () => {
    const adapter = "0xada0000000000000000000000000000000000009";
    db.__seedWindow({ emitterAddress: adapter, communityId: 1, moduleKey: "TREASURY_ADAPTER" });
    const kind = `0x${Buffer.from("cap").toString("hex").padEnd(64, "0")}`;

    await emit("TreasuryAdapter:PolicyUpdated", fakeEvent({ kind, target: TOKEN, value: 500n }, { emitter: adapter, logIndex: 7, tx: TX }), context());

    expect(db.__rows(treasuryPolicyEvents)).toEqual([expect.objectContaining({ id: `${TX}:7`, source: "adapter", value: "500", logIndex: 7 })]);
  });
});
