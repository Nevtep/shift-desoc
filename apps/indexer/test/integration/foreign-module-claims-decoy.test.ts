// Verifier probes for SHI-359, second round: a stronger decoy of the AccessManager (independent of the author's tests).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { communityRoles, emitterMappingWindows } from "../../ponder.schema";
import { ALICE, MODULE, createChain } from "../support/chain-events";
import { createRealStore } from "../support/real-store";
import "../../src/index";
import "../../src/roles/role-handlers";

const MANAGER = "0x00000000000000000000000000000000000000b2";
const DECOY = "0x00000000000000000000000000000000000000d0";
const stores: any[] = [];
beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(async () => { vi.restoreAllMocks(); for (const s of stores.splice(0)) await s.close().catch(() => {}); });

describe.each(["realtime", "historical"] as const)("%s", (mode) => {
  const run = async (strangerAfterWiring: boolean) => {
    const store = await createRealStore(); stores.push(store);
    const chain = createChain(store, mode);
    chain.deploy(MANAGER);
    chain.deploy(DECOY, { communityId: 2n, authority: MANAGER });
    chain.deploy(MODULE, { communityId: 1n, authority: MANAGER });
    const stranger = async () => {
      await chain.register("membershipToken", 2n, DECOY); // a wired field, its own module
      await chain.register("verifierPowerToken", 2n, MODULE); // community 1's real, wired module, in community 2's record on-chain
      await chain.register("accessManager", 2n, MANAGER);
    };
    if (!strangerAfterWiring) await stranger();
    await chain.register("accessManager", 1n, MANAGER);
    await chain.register("membershipToken", 1n, MODULE);
    await chain.wire(MANAGER, MODULE);
    if (strangerAfterWiring) await stranger();
    await chain.send("ShiftAccessManager:RoleGranted", { roleId: 7n, account: ALICE, delay: 0, since: 0, newMember: true }, { emitter: MANAGER });
    const windows = (await store.rows(emitterMappingWindows)).filter((w: any) => w.emitterAddress === MANAGER && String(w.id).startsWith("open:"));
    return { windows: windows.map((w: any) => w.communityId).sort(), roles: (await store.rows(communityRoles)).map((r: any) => r.communityId) };
  };
  test("stranger with a decoy in a wired field and community 1's module in its record, before the wiring", async () => {
    expect(await run(false)).toEqual({ windows: [1], roles: [1] });
  });
  test("the same after community 1 wired its roles", async () => {
    expect(await run(true)).toEqual({ windows: [1], roles: [1] });
  });
});
