import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { communityRoles, emitterMappingWindows, requests } from "../../ponder.schema";
import { ALICE, MODULE, createChain } from "../support/chain-events";
import { createRealStore } from "../support/real-store";

import "../../src/index";
import "../../src/roles/role-handlers";

// Verifier probes for SHI-359 (independent of the author's tests).

const MANAGER = "0x00000000000000000000000000000000000000b2";
const DECOY = "0x00000000000000000000000000000000000000d0";
const OLD = "0x00000000000000000000000000000000000000d1";

const stores: Array<Awaited<ReturnType<typeof createRealStore>>> = [];
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) await store.close().catch(() => {});
});

describe.each(["realtime", "historical"] as const)("%s", (mode) => {
  const newChain = async (client: Record<string, any> = {}) => {
    const store = await createRealStore();
    stores.push(store);
    return { store, chain: createChain(store, mode, client) };
  };
  const request = (chain: ReturnType<typeof createChain>, requestId: bigint) =>
    chain.send("RequestHub:RequestCreated", { requestId, communityId: 1n, author: ALICE, title: "t", cid: "ipfs://t", tags: [] }, { emitter: MODULE });

  // Staging node: 500 blocks per eth_getLogs (PONDER_RPC_MAX_BLOCK_RANGE 450). Base makes a block every 0.2 s.
  test("a wizard that registers a module more than PONDER_RPC_MAX_BLOCK_RANGE blocks after deploying it is indexed", async () => {
    const { store, chain } = await newChain({ maxLogRange: 450 });
    chain.deploy(MODULE, { communityId: 1n });
    chain.mine(600); // two minutes on Base between the deploy and the registration
    await chain.register("requestHub", 1n, MODULE);
    await request(chain, 1n);
    expect((await store.rows(requests)).map((row) => [row.communityId, row.requestId])).toEqual([[1, 1]]);
  });

  test("any community admin who registers an old contract of its own does not stop the indexer", async () => {
    const { store, chain } = await newChain({ maxLogRange: 450 });
    chain.deploy(OLD, {}); // a contract with no communityId(), deployed long before: "first community keeps it, as before"
    chain.mine(5_000);
    await chain.register("requestHub", 2n, OLD);
    chain.deploy(MODULE, { communityId: 1n });
    await chain.register("requestHub", 1n, MODULE);
    await request(chain, 1n);
    expect((await store.rows(requests)).map((row) => row.communityId)).toEqual([1]);
  });

  test("a decoy module of the stranger's own community that names community 1's AccessManager does not take its roles", async () => {
    const { store, chain } = await newChain();
    chain.deploy(MANAGER);
    chain.deploy(DECOY, { communityId: 2n, authority: MANAGER });
    await chain.register("requestHub", 2n, DECOY); // its own module: counts for community 2
    await chain.register("accessManager", 2n, MANAGER); // proven by the decoy
    chain.deploy(MODULE, { communityId: 1n, authority: MANAGER });
    await chain.register("accessManager", 1n, MANAGER);
    await chain.register("membershipToken", 1n, MODULE);
    // Adapted by the author: the real proof of community 1 is the role wiring of its deploy, which only its admin can
    // write (the probe registered MODULE as draftsManager, a module the deploy does not wire, and had no wiring step)
    await chain.wire(MANAGER, MODULE);
    await chain.send("ShiftAccessManager:RoleGranted", { roleId: 7n, account: ALICE, delay: 0, since: 0, newMember: true }, { emitter: MANAGER });
    const windows = (await store.rows(emitterMappingWindows)).filter((w) => w.emitterAddress === MANAGER && String(w.id).startsWith("open:"));
    expect.soft(windows.map((w) => w.communityId).sort()).toEqual([1]);
    expect((await store.rows(communityRoles)).map((row) => row.communityId)).toEqual([1]);
  });
});
