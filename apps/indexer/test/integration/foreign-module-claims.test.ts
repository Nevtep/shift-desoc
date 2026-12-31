import { createClient, custom } from "viem";
import { readContract as readWithViem } from "viem/actions";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import * as tables from "../../ponder.schema";
import {
  communityRoles,
  emitterMappingActive,
  emitterMappingWindows,
  paramChanges,
  proposals,
  requests,
  treasurySafeAddresses,
  unmappedEmitterAlerts,
  verifierEvents,
} from "../../ponder.schema";
import { ALICE, MODULE, ZERO, createChain } from "../support/chain-events";
import { createRealStore } from "../support/real-store";

import "../../src/index";
import "../../src/params/param-handlers";
import "../../src/roles/role-handlers";
import "../../src/verifiers/roster-handlers";

// SHI-359: a registration counts only for the community its contract belongs to, and what a contract said before its
// registration never lands in a community that did not register it. Real logs through the real handlers into the two
// stores of Ponder.

const HOSTILE = "0x00000000000000000000000000000000000000ee";
const TOKEN = "0x00000000000000000000000000000000000000b0";
const GOVERNOR = "0x00000000000000000000000000000000000000b1";
const MANAGER = "0x00000000000000000000000000000000000000b2";
const SAFE = "0x00000000000000000000000000000000000000b3";
const GUARD = "0x00000000000000000000000000000000000000b4";
const ELECTION = "0x00000000000000000000000000000000000000b5";

const stores: Array<Awaited<ReturnType<typeof createRealStore>>> = [];
const readContract = vi.fn();
const getStorageAt = vi.fn();

beforeEach(() => {
  for (const mock of [readContract, getStorageAt]) mock.mockReset();
  vi.stubEnv("INDEXER_CATCH_UP_RETRY_MS", "0"); // no waits between attempts in tests
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const store of stores.splice(0)) await store.close().catch(() => {});
});

/** The node fails: viem's own error for it, which is no answer of the contract. */
const nodeFailure = (request: unknown) => {
  const client = createClient({
    transport: custom({ request: async () => { throw Object.assign(new Error("Internal error"), { code: -32603 }); } }, { retryCount: 0 }),
  });
  return readWithViem(client, request as any);
};

describe.each(["realtime", "historical"] as const)("%s", (mode) => {
  let store: Awaited<ReturnType<typeof createRealStore>>;
  let chain: ReturnType<typeof createChain>;
  const newChain = async (options: Record<string, unknown> = {}) => {
    const created = await createRealStore();
    stores.push(created);
    return { store: created, chain: createChain(created, mode, { readContract, getStorageAt, ...options }) };
  };
  beforeEach(async () => {
    ({ store, chain } = await newChain());
  });

  const request = (on: ReturnType<typeof createChain>, requestId: bigint, { title = "t", communityId = 1n, emitter = MODULE, deliver = true } = {}) =>
    on.send("RequestHub:RequestCreated", { requestId, communityId, author: ALICE, title, cid: `ipfs://${title}`, tags: [] }, { emitter, deliver });
  const closeRequest = (on: ReturnType<typeof createChain>, requestId: bigint, { emitter = MODULE, deliver = true } = {}) =>
    on.send("RequestHub:RequestStatusChanged", { requestId, newStatus: 2, moderator: ALICE }, { emitter, deliver });
  const proposal = (proposalId: bigint, emitter = GOVERNOR) =>
    chain.send("ShiftGovernor:ProposalCreated", { proposalId, proposer: ALICE, targets: [], values: [], signatures: [], calldatas: [], voteStart: 1n, voteEnd: 2n, description: "d" }, { emitter });
  const roleGranted = (deliver = true) => chain.send("ShiftAccessManager:RoleGranted", { roleId: 7n, account: ALICE, delay: 0, since: 0, newMember: true }, { emitter: MANAGER, deliver });
  const requestsOf = async (of = store) => (await of.rows(requests))
      .sort((a, b) => a.communityId - b.communityId || a.requestId - b.requestId)
      .map((row) => [row.communityId, row.requestId, row.cid, row.status]);
  const windowsOf = async (communityId: number, of = store) => (await of.rows(emitterMappingWindows)).filter((window) => window.communityId === communityId && String(window.id).startsWith("open:"));

  describe("a stranger who registers a module of another community gets none of its events (acceptance 1)", () => {
    test("before the real registration, which still recovers it, with what it said before", async () => {
      chain.deploy(MODULE, { communityId: 1n });
      await request(chain, 1n, { title: "first", deliver: false }); // nobody registered it yet: live indexing does not see it
      await chain.register("requestHub", 2n, MODULE);
      await request(chain, 2n, { title: "second" });
      await closeRequest(chain, 2n);
      expect(await requestsOf()).toEqual([]);
      await chain.register("requestHub", 1n, MODULE);
      await request(chain, 3n, { title: "third" });
      await closeRequest(chain, 1n);
      expect(await requestsOf()).toEqual([
        [1, 1, "ipfs://first", "ARCHIVED"],
        [1, 2, "ipfs://second", "ARCHIVED"],
        [1, 3, "ipfs://third", "OPEN_DEBATE"],
      ]);
      expect(await windowsOf(2)).toEqual([]);
      expect(await store.rows(emitterMappingActive)).toEqual([expect.objectContaining({ emitterAddress: MODULE, communityId: 1 })]);
    });

    test("after the real registration", async () => {
      chain.deploy(MODULE, { communityId: 1n });
      await chain.register("requestHub", 1n, MODULE);
      await chain.register("requestHub", 2n, MODULE);
      await request(chain, 1n);
      await closeRequest(chain, 1n);
      expect(await requestsOf()).toEqual([[1, 1, "ipfs://t", "ARCHIVED"]]);
      expect(await windowsOf(2)).toEqual([]);
    });

    test("its governor: the membership token the governor names is of community 1", async () => {
      chain.deploy(TOKEN, { communityId: 1n });
      chain.deploy(GOVERNOR, { token: TOKEN });
      await chain.register("governor", 2n, GOVERNOR);
      await proposal(1n);
      expect(await store.rows(proposals)).toEqual([]);
      await chain.register("governor", 1n, GOVERNOR);
      await proposal(2n);
      expect((await store.rows(proposals)).map((row) => row.communityId)).toEqual([1, 1]);
      expect(await windowsOf(2)).toEqual([]);
    });

    test("its access manager: a module of community 1 names it as its authority", async () => {
      chain.deploy(MANAGER);
      chain.deploy(MODULE, { communityId: 1n, authority: MANAGER });
      await roleGranted(false); // its constructor, before anyone registered it
      await chain.register("accessManager", 2n, MANAGER);
      await roleGranted();
      expect(await store.rows(communityRoles)).toEqual([]);
      await chain.register("accessManager", 1n, MANAGER);
      await chain.register("membershipToken", 1n, MODULE); // the module that names it, later in the same batch
      expect(await store.rows(communityRoles)).toEqual([]); // a module that names it is not enough: anyone can deploy one
      await chain.wire(MANAGER, MODULE); // the role wiring after the registration, which only its admin can do
      expect((await store.rows(communityRoles)).map((row) => row.communityId)).toEqual([1]);
      expect(await windowsOf(2)).toEqual([]);
    });

    test("its Safe: the guard of the Safe is of community 1 and guards that Safe", async () => {
      chain.deploy(SAFE, { guard: GUARD });
      chain.deploy(GUARD, { communityId: 1n, safe: SAFE });
      readContract.mockImplementation(async ({ functionName }: any) => (functionName === "getOwners" ? [ALICE] : functionName === "getThreshold" ? 1n : [[], ZERO]));
      getStorageAt.mockResolvedValue(`0x${"0".repeat(64)}`);
      await chain.register("treasuryVault", 2n, SAFE);
      expect(await store.rows(treasurySafeAddresses)).toEqual([]);
      await chain.register("treasuryVault", 1n, SAFE);
      expect(await store.rows(treasurySafeAddresses)).toEqual([{ safe: SAFE, communityId: 1 }]);
      expect(await windowsOf(2)).toEqual([]);
    });
  });

  describe("a false item and a real one with the same id, before and after the registration (acceptance 4)", () => {
    test("requests", async () => {
      await request(chain, 1n, { title: "fake", emitter: HOSTILE });
      await request(chain, 50n, { title: "fake", emitter: HOSTILE });
      chain.deploy(MODULE, { communityId: 1n });
      await chain.register("requestHub", 1n, MODULE);
      await request(chain, 1n, { title: "real" });
      await request(chain, 1n, { title: "fake", emitter: HOSTILE });
      await closeRequest(chain, 1n, { emitter: HOSTILE });
      await request(chain, 2n, { title: "real" });
      expect(await requestsOf()).toEqual([
        [1, 1, "ipfs://real", "OPEN_DEBATE"],
        [1, 2, "ipfs://real", "OPEN_DEBATE"],
      ]);
    });

    test("verifier power", async () => {
      const adjust = (newPower: bigint, emitter: string) =>
        chain.send("VerifierElection:VerifierPowerAdjusted", { communityId: 1n, verifier: ALICE, oldPower: 0n, newPower, reasonCID: "r" }, { emitter });
      await adjust(99n, HOSTILE);
      chain.deploy(ELECTION, { communityId: 1n });
      await chain.register("verifierElection", 1n, ELECTION);
      await adjust(5n, ELECTION);
      await adjust(77n, HOSTILE);
      expect((await store.rows(verifierEvents)).map((row) => [row.communityId, row.newPower])).toEqual([[1, 5n]]);
    });
  });

  test("a hostile contract that says it is of community 1 is not registered by another community", async () => {
    chain.deploy(HOSTILE, { communityId: 1n });
    await chain.register("requestHub", 2n, HOSTILE);
    await request(chain, 1n, { title: "fake", emitter: HOSTILE });
    expect(await requestsOf()).toEqual([]);
    expect(await store.rows(emitterMappingWindows)).toEqual([]);
  });

  test("the ParamController is shared: every community that registers it keeps it", async () => {
    const PARAMS = "0x00000000000000000000000000000000000000cc";
    chain.deploy(PARAMS);
    await chain.register("paramController", 1n, PARAMS);
    await chain.register("paramController", 2n, PARAMS);
    expect((await store.rows(emitterMappingWindows)).map((window) => window.communityId).sort()).toEqual([1, 2]);
  });

  test("a failed read of communityId() is no answer: the registration waits for the node (scope 5)", async () => {
    const module = chain.deploy(MODULE, { communityId: nodeFailure });
    await expect(chain.register("requestHub", 1n, MODULE)).rejects.toThrow("Internal error");
    expect(await store.rows(emitterMappingWindows)).toEqual([]);
    module.communityId = 1n;
    await chain.replay();
    await request(chain, 1n);
    expect(await requestsOf()).toEqual([[1, 1, "ipfs://t", "OPEN_DEBATE"]]);
  });

  test("a deploy by script or by wizard: modules first, then their registration (acceptance 2)", async () => {
    chain.deploy(MANAGER);
    await roleGranted(false);
    chain.deploy(TOKEN, { communityId: 1n, authority: MANAGER });
    chain.deploy(GOVERNOR, { token: TOKEN });
    chain.deploy(MODULE, { communityId: 1n, authority: MANAGER });
    await request(chain, 1n, { deliver: false });
    for (const [name, address] of [["accessManager", MANAGER], ["membershipToken", TOKEN], ["governor", GOVERNOR], ["requestHub", MODULE]] as const) {
      await chain.register(name, 1n, address);
    }
    await chain.wire(MANAGER, TOKEN); // wireCommunityRoles runs after the registration
    await request(chain, 2n);
    await proposal(1n);
    expect((await requestsOf()).map(([communityId, id]) => [communityId, id])).toEqual([[1, 1], [1, 2]]);
    expect((await store.rows(communityRoles)).map((row) => row.communityId)).toEqual([1]);
    expect((await store.rows(proposals)).map((row) => row.communityId)).toEqual([1]);
  });

  /** Every table but the alerts, in one order. */
  const dataOf = async (of: Awaited<ReturnType<typeof createRealStore>>) => {
    const out: Record<string, string[]> = {};
    for (const [name, table] of Object.entries(tables as Record<string, any>)) {
      const isTable = Object.values(table ?? {}).some((column: any) => column?.columnType);
      if (!isTable || name === "unmappedEmitterAlerts") continue;
      out[name] = (await of.rows(table)).map((row) => JSON.stringify(row, (_k, v) => (typeof v === "bigint" ? `${v}n` : v))).sort();
    }
    return out;
  };

  describe("the past of a module costs few reads (SHI-449)", () => {
    test("a module deployed shortly before its registration: one read of its code in the past, however old the chain is", async () => {
      vi.stubEnv("COMMUNITY_REGISTRY_START_BLOCK", "1");
      chain.mine(500_000);
      chain.deploy(MODULE, { communityId: 1n });
      await request(chain, 1n, { deliver: false });
      chain.mine(400);
      const { block } = await chain.register("requestHub", 1n, MODULE);
      expect((await requestsOf()).map(([, id]) => id)).toEqual([1]);
      expect([...new Set(chain.codeReads.map(({ at }) => at).filter((at) => at < Number(block.number)))]).toHaveLength(1);
    });

    test.each([999, 1_001, 4_001, 16_001, 64_001])("its first log is read %i blocks after it, and the window starts no later than it", async (distance) => {
      vi.stubEnv("COMMUNITY_REGISTRY_START_BLOCK", "1");
      chain.mine(500_000);
      chain.deploy(MODULE, { communityId: 1n });
      const first = await request(chain, 1n, { deliver: false });
      chain.mine(distance);
      await chain.register("requestHub", 1n, MODULE);
      expect((await requestsOf()).map(([, id]) => id)).toEqual([1]);
      const [window] = await windowsOf(1);
      expect(window.activeFromBlock <= first.block.number).toBe(true);
      expect(await store.rows(unmappedEmitterAlerts)).toEqual([]);
    });

    test("the limit of blocks is exact: a contract at the limit is read, one block older is not", async () => {
      vi.stubEnv("COMMUNITY_REGISTRY_START_BLOCK", "1");
      vi.stubEnv("INDEXER_CATCH_UP_MAX_BLOCKS", "5000");
      for (const [distance, ids, alerts] of [[4_998, [1], 0], [4_999, [], 1]] as const) {
        const { store: of, chain: on } = await newChain();
        on.mine(50_000);
        on.deploy(MODULE, { communityId: 1n });
        await request(on, 1n, { deliver: false }); // one block after its creation
        on.mine(distance);
        await on.register("requestHub", 1n, MODULE);
        expect((await requestsOf(of)).map(([, id]) => id)).toEqual(ids);
        expect(await of.rows(unmappedEmitterAlerts)).toHaveLength(alerts);
      }
    });

    test("the modules registered in one block are read together", async () => {
      let open = 0;
      let most = 0;
      ({ store, chain } = await newChain({
        beforeCode: async () => {
          open += 1;
          most = Math.max(most, open);
          await new Promise((resolve) => setTimeout(resolve, 5));
          open -= 1;
        },
      }));
      const names = ["requestHub", "draftsManager", "engagementsManager", "verifierManager"];
      const modules = names.map((_, i) => `0x${(0xe0 + i).toString(16).padStart(40, "0")}`);
      for (const module of modules) chain.deploy(module, { communityId: 1n });
      await request(chain, 1n, { emitter: modules[0], deliver: false });
      chain.record(1n, Object.fromEntries(names.map((name, i) => [name, modules[i]!]))); // the registry at the end of the block
      for (const [i, name] of names.entries()) await chain.register(name, 1n, modules[i], ZERO, { logIndex: i, sameBlock: i > 0 });
      expect(most).toBeGreaterThan(1);
      expect((await requestsOf()).map(([, id]) => id)).toEqual([1]);
      expect(await windowsOf(1)).toHaveLength(4);
    });

    test("a registration that waits is checked once for each block, not once for each module of the block", async () => {
      chain.deploy(MANAGER);
      await chain.register("accessManager", 1n, MANAGER);
      const checks = () => chain.contractReads.filter((read) => read === `${MANAGER}:communityId`).length;
      const before = checks();
      const names = ["requestHub", "draftsManager", "verifierManager"];
      const modules = names.map((_, i) => `0x${(0xe0 + i).toString(16).padStart(40, "0")}`);
      for (const module of modules) chain.deploy(module, { communityId: 1n });
      for (const [i, name] of names.entries()) await chain.register(name, 1n, modules[i], ZERO, { logIndex: i, sameBlock: i > 0 });
      expect(checks() - before).toBe(2); // once when the block is read together, once when it is checked
      chain.deploy(TOKEN, { communityId: 1n, authority: MANAGER });
      await chain.wire(MANAGER, TOKEN);
      await chain.register("membershipToken", 1n, TOKEN); // a later block: it is checked again, and now it is proven
      expect((await windowsOf(1)).map((window) => window.emitterAddress)).toContain(MANAGER);
    });

    test("an old module: the read starts at most 16,000 blocks before its creation, so empty ranges do not spend its requests", async () => {
      vi.stubEnv("COMMUNITY_REGISTRY_START_BLOCK", "1");
      chain.mine(1_200_000);
      const { at } = chain.deploy(MODULE, { communityId: 1n });
      await request(chain, 1n, { deliver: false });
      chain.mine(257_000);
      await chain.register("requestHub", 1n, MODULE);
      expect((await requestsOf()).map(([, id]) => id)).toEqual([1]);
      const [window] = await windowsOf(1);
      expect(Number(window.activeFromBlock)).toBeLessThanOrEqual(at);
      expect(Number(window.activeFromBlock)).toBeGreaterThan(at - 16_000);
    });

    test("modules of another community in the record of a community: their past is not searched", async () => {
      const foreign = [0xe0, 0xe1, 0xe2].map((n) => `0x${n.toString(16).padStart(40, "0")}`);
      for (const module of [...foreign, MODULE]) chain.deploy(module, { communityId: 2n });
      chain.record(1n, { draftsManager: foreign[0]!, engagementsManager: foreign[1]!, verifierManager: foreign[2]! });
      await chain.register("requestHub", 1n, MODULE);
      expect(chain.codeReads.map(({ address }) => address)).toEqual([MODULE]); // only whether the registered one has code
    });

    test("a node that fails while they are read together changes nothing: each registration asks again", async () => {
      let failures = 2; // one for each module of the community read together
      ({ store, chain } = await newChain({
        beforeCode: async () => {
          if (failures-- > 0) throw new Error("fetch failed");
        },
      }));
      chain.deploy(MODULE, { communityId: 1n });
      chain.deploy(ELECTION, { communityId: 1n });
      chain.deploy(HOSTILE, { communityId: 2n });
      chain.record(1n, { requestHub: MODULE, verifierElection: ELECTION, engagementsManager: HOSTILE });
      await chain.register("requestHub", 1n, MODULE);
      await chain.register("verifierElection", 1n, ELECTION, ZERO, { logIndex: 1, sameBlock: true });
      await chain.register("engagementsManager", 1n, HOSTILE, ZERO, { logIndex: 2, sameBlock: true });
      expect((await windowsOf(1)).map((window) => window.emitterAddress).sort()).toEqual([MODULE, ELECTION].sort());
    });

    test("a module replaced later: the modules that already count are not read again", async () => {
      const NEXT = "0x00000000000000000000000000000000000000e9";
      for (const [name, module] of [["requestHub", MODULE], ["verifierElection", ELECTION]] as const) {
        chain.deploy(module, { communityId: 1n });
        await chain.register(name, 1n, module);
      }
      chain.deploy(NEXT, { communityId: 1n });
      const before = chain.codeReads.length;
      await chain.register("requestHub", 1n, NEXT, MODULE);
      expect([...new Set(chain.codeReads.slice(before).map(({ address }) => address))]).toEqual([NEXT]);
    });
  });

  test("a reindex gives the same rows as live indexing, in every table (acceptance 3)", async () => {
    const PARAMS = "0x00000000000000000000000000000000000000cc";
    const run = async (reindex: boolean) => {
      const { store: of, chain: on } = await newChain();
      readContract.mockImplementation(async ({ functionName }: any) => (functionName === "paramController" ? PARAMS : undefined));
      on.deploy(PARAMS);
      on.deploy(MANAGER);
      await on.send("ShiftAccessManager:RoleGranted", { roleId: 7n, account: ALICE, delay: 0, since: 0, newMember: true }, { emitter: MANAGER, deliver: reindex });
      on.deploy(TOKEN, { communityId: 1n, authority: MANAGER });
      on.deploy(MODULE, { communityId: 1n });
      await on.send("ParamController:UintParamSet", { communityId: 1n, key: `0x${"11".repeat(32)}`, value: 5n }, { emitter: PARAMS, deliver: reindex });
      await request(on, 1n, { title: "early", deliver: reindex });
      await request(on, 7n, { title: "fake", emitter: HOSTILE, deliver: reindex });
      await closeRequest(on, 1n, { deliver: reindex });
      await on.wire(MANAGER, TOKEN, { deliver: reindex });
      await on.register("accessManager", 1n, MANAGER);
      await on.register("membershipToken", 1n, TOKEN);
      await on.register("paramController", 1n, PARAMS);
      await on.register("requestHub", 1n, MODULE);
      await request(on, 2n);
      return { store: of, data: await dataOf(of) };
    };
    const live = await run(false);
    expect(await requestsOf(live.store)).toEqual([
      [1, 1, "ipfs://early", "ARCHIVED"],
      [1, 2, "ipfs://t", "OPEN_DEBATE"],
    ]);
    expect(live.data.paramChanges).toHaveLength(1);
    expect(live.data.communityRoles).toHaveLength(1);
    expect((await run(true)).data).toEqual(live.data);
  });

  describe("the catch-up (correction of the verifier and the review)", () => {
    test("a node that allows fewer blocks per eth_getLogs than the catch-up spans: it reads it in parts", async () => {
      ({ store, chain } = await newChain({ maxLogRange: 450 }));
      chain.deploy(MODULE, { communityId: 1n });
      await request(chain, 1n, { deliver: false });
      chain.mine(2_000);
      await request(chain, 2n, { deliver: false });
      await chain.register("requestHub", 1n, MODULE);
      expect((await requestsOf()).map(([, id]) => id)).toEqual([1, 2]);
      expect(chain.calls.get("eth_getBlockByNumber")).toBe(2); // one for each block with logs, none for each log
      expect(chain.calls.get("eth_getTransactionByHash")).toBeUndefined();
    });

    test.each(["eth_getLogs", "eth_getBlockByNumber"])("a node that does not answer %s: the indexer stops and reads it all again", async (method) => {
      chain.deploy(MODULE, { communityId: 1n });
      await request(chain, 1n, { deliver: false });
      chain.fail(method);
      await expect(chain.register("requestHub", 1n, MODULE)).rejects.toThrow("fetch failed");
      expect(chain.calls.get(method)).toBe(6); // asked again 5 times (INDEXER_CATCH_UP_RETRIES)
      chain.recover();
      const fresh = await createRealStore(); // Ponder takes its tables back to before the event
      stores.push(fresh);
      await chain.restart(fresh);
      store = fresh;
      expect((await requestsOf()).map(([, id]) => id)).toEqual([1]);
      expect(await store.rows(unmappedEmitterAlerts)).toEqual([]);
    });

    test("a node that refuses too many results, in other words than a range: it asks for less, and no log is lost", async () => {
      vi.stubEnv("INDEXER_CATCH_UP_MAX_LOGS", "2"); // the limit of logs is gone: a stranger who fills the past of a module erases nothing
      ({ store, chain } = await newChain({ maxLogs: 2 }));
      chain.deploy(MODULE, { communityId: 1n });
      for (const id of [1n, 2n, 3n, 4n, 5n]) await request(chain, id, { deliver: false });
      await chain.register("requestHub", 1n, MODULE);
      expect((await requestsOf()).map(([, id]) => id)).toEqual([1, 2, 3, 4, 5]);
      expect(await store.rows(unmappedEmitterAlerts)).toEqual([]);
    });

    test("a node that refuses even the logs of one block: that block is skipped, an alert says which, and the indexer goes on", async () => {
      ({ store, chain } = await newChain({ maxLogs: 1 }));
      chain.deploy(MODULE, { communityId: 1n });
      await request(chain, 1n, { deliver: false });
      await chain.send("RequestHub:RequestCreated", { requestId: 2n, communityId: 1n, author: ALICE, title: "t", cid: "ipfs://t", tags: [] }, { deliver: false, logIndex: 1, sameBlock: true });
      await chain.register("requestHub", 1n, MODULE);
      await request(chain, 3n);
      expect((await requestsOf()).map(([, id]) => id)).toEqual([3]);
      const [block] = (await store.rows(unmappedEmitterAlerts)).map((alert) => alert.eventName);
      expect(block).toMatch(/^catch-up incomplete: the node refuses the logs of block \d+$/);
    });

    test("a contract deployed longer ago than the limit: not read, an alert says so, and the indexer goes on", async () => {
      vi.stubEnv("INDEXER_CATCH_UP_MAX_BLOCKS", "100");
      chain.deploy(MODULE, { communityId: 1n });
      await request(chain, 1n, { deliver: false });
      chain.mine(200);
      await chain.register("requestHub", 1n, MODULE);
      await request(chain, 2n);
      expect((await requestsOf()).map(([, id]) => id)).toEqual([2]);
      expect(chain.calls.get("eth_getLogs")).toBeUndefined();
      expect(await store.rows(unmappedEmitterAlerts)).toContainEqual(expect.objectContaining({ emitterAddress: MODULE, eventName: "catch-up skipped: more than 100 blocks" }));
    });

    test("the default limit is three days of Base (1,296,000 blocks)", async () => {
      const NEXT = "0x00000000000000000000000000000000000000ab";
      chain.deploy(MODULE, { communityId: 1n });
      await request(chain, 1n, { deliver: false });
      chain.mine(1_295_900);
      await chain.register("requestHub", 1n, MODULE); // within three days: read
      chain.deploy(NEXT, { communityId: 1n });
      await request(chain, 2n, { emitter: NEXT, deliver: false });
      chain.mine(1_296_100);
      await chain.register("requestHub", 1n, NEXT, MODULE); // past them: not read
      expect((await requestsOf()).map(([, id]) => id)).toEqual([1]);
      expect(await store.rows(unmappedEmitterAlerts)).toContainEqual(expect.objectContaining({ emitterAddress: NEXT, eventName: "catch-up skipped: more than 1296000 blocks" }));
    });

    describe("one range at a time, at a bounded cost (third correction)", () => {
      /** A module with a request every 500 blocks, read in ranges of 450 blocks. */
      const spread = async (on: ReturnType<typeof createChain>, count: number) => {
        on.deploy(MODULE, { communityId: 1n });
        for (let id = 1; id <= count; id++) {
          await request(on, BigInt(id), { deliver: false });
          on.mine(500);
        }
      };
      const rpc = (code: number, message: string) => () => Object.assign(new Error(message), { code });

      test("each range is given before the next one is read: never more than one range in memory", async () => {
        vi.stubEnv("PONDER_RPC_MAX_BLOCK_RANGE", "450");
        const seen: number[] = [];
        ({ store, chain } = await newChain({
          beforeRequest: async (method: string) => {
            // What the handlers wrote so far, in the store of this mode (the historical one holds rows until a flush)
            if (method === "eth_getLogs") seen.push((await Promise.all(["1", "2", "3"].map((id) => store[mode].find(requests, { id: `1:${id}` })))).filter(Boolean).length);
          },
        }));
        await spread(chain, 3);
        seen.length = 0;
        await chain.register("requestHub", 1n, MODULE);
        expect((await requestsOf()).map(([, id]) => id)).toEqual([1, 2, 3]);
        // The rows of the requests already read are in the store when the next range is asked for
        expect(seen[0]).toBe(0);
        expect(seen.at(-1)).toBe(3);
        expect(seen).toEqual([...seen].sort((a, b) => a - b));
        expect(new Set(seen)).toEqual(new Set([0, 1, 2, 3]));
      });

      test("past INDEXER_CATCH_UP_MAX_REQUESTS it stops: what it read is given, and an alert names the module and the last block", async () => {
        vi.stubEnv("PONDER_RPC_MAX_BLOCK_RANGE", "450");
        vi.stubEnv("INDEXER_CATCH_UP_MAX_REQUESTS", "3");
        await spread(chain, 3);
        await chain.register("requestHub", 1n, MODULE);
        await request(chain, 9n);
        // eth_getLogs (request 1), its block (2), eth_getLogs of the next range (3): its block is one too many
        expect((await requestsOf()).map(([, id]) => id)).toEqual([1, 9]);
        const alerts = await store.rows(unmappedEmitterAlerts);
        expect(alerts).toEqual([expect.objectContaining({ emitterAddress: MODULE, moduleKeyHint: "REQUEST_HUB" })]);
        expect(alerts[0]!.eventName).toMatch(/^catch-up incomplete: stopped after 3 requests, at block \d+$/);
        const block = Number(/at block (\d+)/.exec(alerts[0]!.eventName)![1]);
        expect(block).toBeGreaterThanOrEqual(102);
        expect(block).toBeLessThan(602); // within the first range: the second request was not given
      });

      test("a node that rate limits (429) is asked again, and nothing is lost", async () => {
        chain.deploy(MODULE, { communityId: 1n });
        await request(chain, 1n, { deliver: false });
        chain.fail("eth_getLogs", { error: () => Object.assign(new Error("Too Many Requests"), { name: "HttpRequestError", status: 429 }), times: 3 });
        await chain.register("requestHub", 1n, MODULE);
        expect((await requestsOf()).map(([, id]) => id)).toEqual([1]);
        expect(await store.rows(unmappedEmitterAlerts)).toEqual([]);
      });

      test("a node that keeps rate limiting stops the indexer: it never skips", async () => {
        chain.deploy(MODULE, { communityId: 1n });
        await request(chain, 1n, { deliver: false });
        chain.fail("eth_getLogs", { error: rpc(-32005, "project ID request rate exceeded") });
        await expect(chain.register("requestHub", 1n, MODULE)).rejects.toThrow("rate exceeded");
        expect(await store.rows(unmappedEmitterAlerts)).toEqual([]);
      });

      test.each([
        ["-32603", () => Object.assign(new Error("internal error"), { code: -32603 })],
        ["HTTP 502", () => Object.assign(new Error("Bad Gateway"), { name: "HttpRequestError", status: 502 })],
        ["a failure nothing explains", () => Object.assign(new Error("separate filters are not supported"), { code: -32099 })],
        ["a node behind the block (-32000)", () => Object.assign(new Error("block 123 is beyond the head"), { code: -32000 })],
      ])("a node that keeps failing (%s) stops the indexer, loudly: the range is not split and nothing is skipped", async (_name, error) => {
        chain.deploy(MODULE, { communityId: 1n });
        await request(chain, 1n, { deliver: false });
        chain.fail("eth_getLogs", { error });
        const failing = chain.register("requestHub", 1n, MODULE);
        await expect(failing).rejects.toThrow();
        expect(chain.calls.get("eth_getLogs")).toBe(6); // the same range, asked again 5 times (INDEXER_CATCH_UP_RETRIES)
        expect(await store.rows(unmappedEmitterAlerts)).toEqual([]);
        expect(console.error).toHaveBeenCalledWith(
          "[indexer] catch-up stuck: the indexer stops and reads the registration again; if it keeps failing, change the RPC",
          expect.objectContaining({ contract: MODULE, moduleKey: "REQUEST_HUB", fromBlock: expect.any(String), toBlock: expect.any(String), failure: expect.any(String) })
        );
        // The same after any number of restarts: a stall is visible, a skipped event is not
        for (const _restart of [1, 2, 3]) {
          const fresh = await createRealStore();
          stores.push(fresh);
          await expect(chain.restart(fresh)).rejects.toThrow();
          expect(await fresh.rows(unmappedEmitterAlerts)).toEqual([]);
        }
        chain.recover();
        const fresh = await createRealStore();
        stores.push(fresh);
        await chain.restart(fresh);
        expect((await requestsOf(fresh)).map(([, id]) => id)).toEqual([1]);
      });

      test("a restart in the middle reads it all again and gives the same rows as a run without one", async () => {
        vi.stubEnv("PONDER_RPC_MAX_BLOCK_RANGE", "450");
        const { store: calm, chain: other } = await newChain();
        await spread(other, 3);
        await other.register("requestHub", 1n, MODULE);
        await spread(chain, 3);
        chain.fail("eth_getLogs", { skip: 1 }); // the node goes down after the first range
        await expect(chain.register("requestHub", 1n, MODULE)).rejects.toThrow("fetch failed");
        chain.recover();
        const fresh = await createRealStore();
        stores.push(fresh);
        await chain.restart(fresh);
        expect(await requestsOf(fresh)).toEqual(await requestsOf(calm));
        expect((await requestsOf(fresh)).map(([, id]) => id)).toEqual([1, 2, 3]);
      });
    });

    test("a contract that proves nothing (first community keeps it) is not caught up", async () => {
      const OLD = "0x00000000000000000000000000000000000000d1";
      chain.deploy(OLD);
      await request(chain, 1n, { emitter: OLD, deliver: false });
      await chain.register("requestHub", 1n, OLD);
      await request(chain, 2n, { emitter: OLD });
      expect((await requestsOf()).map(([, id]) => id)).toEqual([2]);
      expect(chain.calls.get("eth_getLogs")).toBeUndefined();
    });

    test("a contract that proves nothing gives no right over it: each community that registers it keeps it", async () => {
      const OLD = "0x00000000000000000000000000000000000000d1";
      chain.deploy(OLD);
      await chain.register("requestHub", 2n, OLD);
      await chain.register("requestHub", 1n, OLD);
      await request(chain, 1n, { emitter: OLD }); // it names community 1
      await request(chain, 2n, { emitter: OLD, communityId: 2n });
      expect((await store.rows(emitterMappingWindows)).map((window) => [window.communityId, window.proof]).sort()).toEqual([[1, "kept"], [2, "kept"]]);
      expect((await requestsOf()).map(([communityId, id]) => [communityId, id])).toEqual([[1, 1], [2, 2]]);
    });

    test("a contract that proved its community is never taken by another one", async () => {
      chain.deploy(MANAGER);
      chain.deploy(TOKEN, { communityId: 1n, authority: MANAGER });
      await chain.wire(MANAGER, TOKEN, { deliver: false });
      await chain.register("membershipToken", 1n, TOKEN);
      await chain.register("accessManager", 1n, MANAGER);
      await chain.register("membershipToken", 2n, TOKEN); // refused: it says community 1
      await chain.register("accessManager", 2n, MANAGER);
      await chain.register("timelock", 2n, MANAGER); // a key that proves nothing: it would be kept, but community 1 proved it
      await roleGranted();
      const windows = (await store.rows(emitterMappingWindows)).filter((window) => String(window.id).startsWith("open:"));
      expect(windows.map((window) => [window.communityId, window.emitterAddress, window.proof]).sort()).toEqual([[1, TOKEN, "proven"], [1, MANAGER, "proven"]]);
      expect((await store.rows(communityRoles)).map((row) => row.communityId)).toEqual([1]);
    });

    test("a stranger who registers a Safe before it has its guard does not take it", async () => {
      readContract.mockImplementation(async ({ functionName }: any) => (functionName === "getOwners" ? [ALICE] : functionName === "getThreshold" ? 1n : [[], ZERO]));
      getStorageAt.mockResolvedValue(`0x${"0".repeat(64)}`);
      const safe = chain.deploy(SAFE);
      await chain.register("treasuryVault", 2n, SAFE); // the stranger, first
      await chain.register("treasuryVault", 1n, SAFE);
      expect(await store.rows(treasurySafeAddresses)).toEqual([]);
      chain.deploy(GUARD, { communityId: 1n, safe: SAFE });
      safe.guard = GUARD; // the deploy installs the guard of community 1
      await chain.send("Safe:ChangedGuard", { guard: GUARD }, { emitter: SAFE });
      expect(await store.rows(treasurySafeAddresses)).toEqual([{ safe: SAFE, communityId: 1 }]);
      expect((await store.rows(emitterMappingWindows)).filter((window) => String(window.id).startsWith("open:")).map((window) => window.communityId)).toEqual([1]);
      await chain.register("treasuryVault", 2n, SAFE); // and again, now that it has its guard
      expect(await store.rows(treasurySafeAddresses)).toEqual([{ safe: SAFE, communityId: 1 }]);
    });

    test("a Safe registered before its guard counts once the adapter of its community sets the guard", async () => {
      readContract.mockImplementation(async ({ functionName }: any) => (functionName === "getOwners" ? [ALICE] : functionName === "getThreshold" ? 1n : [[], ZERO]));
      getStorageAt.mockResolvedValue(`0x${"0".repeat(64)}`);
      const ADAPTER = "0x00000000000000000000000000000000000000c5";
      chain.deploy(ADAPTER, { communityId: 1n });
      await chain.register("treasuryAdapter", 1n, ADAPTER);
      const safe = chain.deploy(SAFE);
      await chain.register("treasuryVault", 1n, SAFE);
      chain.deploy(GUARD, { communityId: 1n, safe: SAFE });
      safe.guard = GUARD;
      await chain.send("TreasuryAdapter:GuardSet", { communityId: 1n, guard: GUARD }, { emitter: ADAPTER });
      expect(await store.rows(treasurySafeAddresses)).toEqual([{ safe: SAFE, communityId: 1 }]);
    });

    test("a module registered again, or under another role, is not read again", async () => {
      const NEXT = "0x00000000000000000000000000000000000000ab";
      chain.deploy(MODULE, { communityId: 1n });
      chain.deploy(NEXT, { communityId: 1n });
      await request(chain, 1n, { deliver: false });
      await chain.register("requestHub", 1n, MODULE);
      await chain.register("requestHub", 1n, NEXT, MODULE);
      await chain.register("requestHub", 1n, MODULE, NEXT);
      await chain.register("draftsManager", 1n, MODULE);
      await request(chain, 2n);
      expect((await requestsOf()).map(([, id]) => id)).toEqual([1, 2]);
      expect(chain.calls.get("eth_getLogs")).toBe(2); // MODULE once, NEXT once
      expect(console.error).not.toHaveBeenCalled();
    });

    test("a refused registration still replaces the previous module of the community", async () => {
      const FOREIGN = "0x00000000000000000000000000000000000000ab";
      chain.deploy(MODULE, { communityId: 1n });
      chain.deploy(FOREIGN, { communityId: 2n });
      await chain.register("requestHub", 1n, MODULE);
      await chain.register("requestHub", 1n, FOREIGN, MODULE);
      expect(await store.rows(emitterMappingActive)).toEqual([]);
      expect((await windowsOf(1)).map((window) => window.activeToBlock)).toEqual([expect.any(BigInt)]);
    });

    test("an AccessManager proven later counts from the event that proves it", async () => {
      chain.deploy(MANAGER);
      chain.deploy(MODULE, { communityId: 1n, authority: MANAGER });
      const registration = await chain.register("accessManager", 1n, MANAGER, ZERO, { logIndex: 5 });
      await chain.register("membershipToken", 1n, MODULE);
      expect(await store.rows(emitterMappingActive)).not.toContainEqual(expect.objectContaining({ emitterAddress: MANAGER }));
      const proof = await chain.wire(MANAGER, MODULE, { logIndex: 2 });
      expect(await store.rows(emitterMappingActive)).toContainEqual(
        expect.objectContaining({ emitterAddress: MANAGER, communityId: 1, activeFromBlock: proof.block.number, activeFromLogIndex: 2 })
      );
      expect(await windowsOf(1)).toContainEqual(expect.objectContaining({ id: `open:31337:${registration.transaction.hash}:5`, emitterAddress: MANAGER }));
    });

    test("the role wiring before the registration proves the AccessManager at once", async () => {
      chain.deploy(MANAGER);
      chain.deploy(TOKEN, { communityId: 1n, authority: MANAGER });
      await roleGranted(false);
      await chain.wire(MANAGER, TOKEN, { deliver: false });
      await chain.register("membershipToken", 1n, TOKEN);
      await chain.register("accessManager", 1n, MANAGER);
      expect((await store.rows(communityRoles)).map((row) => row.communityId)).toEqual([1]);
    });

    test("a ParamController is caught up once, at its first registration", async () => {
      const PARAMS = "0x00000000000000000000000000000000000000cc";
      readContract.mockImplementation(async ({ functionName }: any) => (functionName === "paramController" ? PARAMS : undefined));
      chain.deploy(PARAMS);
      await chain.send("ParamController:UintParamSet", { communityId: 1n, key: `0x${"11".repeat(32)}`, value: 5n }, { emitter: PARAMS, deliver: false });
      await chain.register("paramController", 1n, PARAMS);
      await chain.register("paramController", 2n, PARAMS);
      expect(await store.rows(paramChanges)).toEqual([expect.objectContaining({ communityId: 1, value: "5" })]);
      expect(chain.calls.get("eth_getLogs")).toBe(1);
    });

    test("a start block before the registry is harmless: the code is not searched below the registry", async () => {
      vi.stubEnv("COMMUNITY_REGISTRY_START_BLOCK", "1");
      ({ store, chain } = await newChain({ registryAt: 90 }));
      chain.deploy(MODULE, { communityId: 1n });
      await request(chain, 1n, { deliver: false });
      await chain.register("requestHub", 1n, MODULE);
      expect((await requestsOf()).map(([, id]) => id)).toEqual([1]);
    });
  });
});
