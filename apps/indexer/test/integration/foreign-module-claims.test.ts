import { createClient, custom } from "viem";
import { readContract as readWithViem } from "viem/actions";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  communityRoles,
  emitterMappingActive,
  emitterMappingWindows,
  proposals,
  requests,
  treasurySafeAddresses,
  verifierEvents,
} from "../../ponder.schema";
import { ALICE, MODULE, ZERO, createChain } from "../support/chain-events";
import { createRealStore } from "../support/real-store";

import "../../src/index";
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
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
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
  const newChain = async () => {
    const created = await createRealStore();
    stores.push(created);
    return { store: created, chain: createChain(created, mode, { readContract, getStorageAt }) };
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
      await chain.register("requestHub", 1n, MODULE); // the module that names it, later in the same batch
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
    await request(chain, 2n);
    await proposal(1n);
    expect((await requestsOf()).map(([communityId, id]) => [communityId, id])).toEqual([[1, 1], [1, 2]]);
    expect((await store.rows(communityRoles)).map((row) => row.communityId)).toEqual([1]);
    expect((await store.rows(proposals)).map((row) => row.communityId)).toEqual([1]);
  });

  test("a reindex gives the same rows as live indexing (acceptance 3)", async () => {
    const run = async (reindex: boolean) => {
      const { store: of, chain: on } = await newChain();
      on.deploy(MODULE, { communityId: 1n });
      await request(on, 1n, { title: "early", deliver: reindex });
      await request(on, 7n, { title: "fake", emitter: HOSTILE, deliver: reindex });
      await closeRequest(on, 1n, { deliver: reindex });
      await on.register("requestHub", 1n, MODULE);
      await request(on, 2n);
      return { requests: await requestsOf(of), windows: await of.rows(emitterMappingWindows), active: await of.rows(emitterMappingActive) };
    };
    const live = await run(false);
    expect(live.requests).toEqual([
      [1, 1, "ipfs://early", "ARCHIVED"],
      [1, 2, "ipfs://t", "OPEN_DEBATE"],
    ]);
    expect(await run(true)).toEqual(live);
  });
});
