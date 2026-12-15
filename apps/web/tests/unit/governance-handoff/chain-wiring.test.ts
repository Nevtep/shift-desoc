import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ readVerificationSnapshot: vi.fn(async () => ({})) }));
vi.mock("../../../lib/deploy/onchain", () => ({ readVerificationSnapshot: h.readVerificationSnapshot }));
vi.mock("../../../lib/deploy/verification", () => ({ evaluateVerificationSnapshot: () => [], allVerificationChecksPassed: () => true }));

import { readHandoffState } from "../../../lib/governance-handoff/chain";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const WALLET = A(0xa1);
const TIMELOCK = A(3);
const SAFE = A(0x51);
const GUARD = A(0x52);
const HELPER = A(0x55);
const modules = { accessManager: A(1), membershipToken: A(2), timelock: TIMELOCK, governor: A(4), credentialManager: A(6), treasuryAdapter: A(0x53), treasuryVault: SAFE };

function client(o: { guard?: () => unknown; helper?: () => unknown; owners?: `0x${string}`[] } = {}) {
  return {
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
      switch (functionName) {
        case "guard": return o.guard ? o.guard() : GUARD;
        case "handoffHelper": return o.helper ? o.helper() : HELPER;
        case "getOwners": return o.owners ?? [WALLET];
        case "getThreshold": return 1n;
        case "hasRole": return [true, 0];
        case "totalSupply": case "balanceOf": return 1n;
        case "delegates": return WALLET;
        case "getCourse": return { exists: false, verifier: A(0) };
        case "communityAdmins": return false;
        default: return "0xrole";
      }
    }),
  };
}
const ctx = { chainId: 84532, communityId: 7, wallet: WALLET, modules: modules as never, communityRegistry: A(5) };

describe("Safe discovery", () => {
  beforeEach(() => h.readVerificationSnapshot.mockClear());

  it("fails the read (never falls back to an EOA treasury) when the guard cannot be read", async () => {
    const c = client({ guard: () => { throw new Error("rpc down"); } });
    await expect(readHandoffState(c as never, ctx)).rejects.toThrow(/rpc down|treasury/i);
    expect(h.readVerificationSnapshot).not.toHaveBeenCalled();
  });

  it("fails the read when the guard has no pinned handoff helper", async () => {
    const c = client({ helper: () => A(0) });
    await expect(readHandoffState(c as never, ctx)).rejects.toThrow(/helper/i);
  });

  it("verifies a Safe-backed community with a Safe (not as EOA treasury)", async () => {
    await readHandoffState(client() as never, ctx);
    const args = h.readVerificationSnapshot.mock.calls[0] as unknown[];
    expect((args[5] as { eoaTreasury: boolean }).eoaTreasury).toBe(false);
    expect((args[5] as { safeOwner?: string }).safeOwner).toBeUndefined();
  });

  it("expects the timelock as Safe owner once the Safe was already handed over (resume before ADMIN moved)", async () => {
    const state = await readHandoffState(client({ owners: [TIMELOCK] }) as never, ctx);
    expect(state.safeHandedOff).toBe(true);
    expect((h.readVerificationSnapshot.mock.calls[0] as unknown[])[5]).toMatchObject({ eoaTreasury: false, safeOwner: TIMELOCK });
  });
});
