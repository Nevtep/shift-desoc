import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ readVerificationSnapshot: vi.fn(async (...args: unknown[]) => ({ probedDeployer: (args[4] as { deployer: string } | undefined)?.deployer })) }));
vi.mock("../../../lib/deploy/onchain", () => ({ readVerificationSnapshot: h.readVerificationSnapshot }));
const CREATOR_ADDR = vi.hoisted(() => "0x00000000000000000000000000000000000000c7");
const b = vi.hoisted(() => ({ readSelectorBindingCheck: vi.fn(async () => ({ key: "ACCESS_SELECTOR_BINDINGS", label: "bindings", passed: true })) }));
vi.mock("../../../lib/governance-handoff/bindings", () => ({ readSelectorBindingCheck: b.readSelectorBindingCheck }));
vi.mock("../../../lib/deploy/verification", () => ({
  evaluateVerificationSnapshot: (snap: { probedDeployer?: string }) =>
    snap.probedDeployer === CREATOR_ADDR ? [{ key: "AUTHORITY_DEPLOYER_ADMIN", label: "Deployer ADMIN", passed: false, failureReason: "still holds ADMIN_ROLE" }] : [{ key: "AUTHORITY_DEPLOYER_ADMIN", label: "Deployer ADMIN", passed: true }],
  allVerificationChecksPassed: (checks: { passed: boolean }[]) => checks.every((c) => c.passed),
}));

import { readHandoffState, verifyGovernanceHandoff } from "../../../lib/governance-handoff/chain";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const WALLET = A(0xa1);
const TIMELOCK = A(3);
const SAFE = A(0x51);
const GUARD = A(0x52);
const HELPER = A(0x55);
const modules = { accessManager: A(1), membershipToken: A(2), timelock: TIMELOCK, governor: A(4), credentialManager: A(6), treasuryAdapter: A(0x53), treasuryVault: SAFE };

function client(o: { guard?: () => unknown; helper?: () => unknown; owners?: `0x${string}`[]; vaultCode?: boolean; ownersThrows?: boolean; workOffers?: `0x${string}` } = {}) {
  return {
    getBytecode: vi.fn(async () => (o.vaultCode === false ? undefined : "0x6080")),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
      switch (functionName) {
        case "guard": return o.guard ? o.guard() : GUARD;
        case "handoffHelper": return o.helper ? o.helper() : HELPER;
        case "getOwners": if (o.ownersThrows) throw new Error("not a safe"); return o.owners ?? [WALLET];
        case "getThreshold": return 1n;
        case "hasRole": return [true, 0];
        case "getAccess": return [0n, 0, 0, 0n];
        case "totalSupply": case "balanceOf": return 1n;
        case "delegates": return WALLET;
        case "getCourse": return { exists: false, verifier: A(0) };
        case "communityAdmins": return false;
        case "extensionModules": if (!o.workOffers) throw new Error("rpc down"); return o.workOffers;
        case "communityAdminCount": return 1n;
        default: return "0xrole";
      }
    }),
  };
}
const ctx = { chainId: 84532, communityId: 7, wallet: WALLET, modules: modules as never, communityRegistry: A(5), formerAdmin: WALLET };

describe("Safe discovery", () => {
  beforeEach(() => {
    h.readVerificationSnapshot.mockClear();
    b.readSelectorBindingCheck.mockClear();
  });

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

  it("blocks a Safe vault whose adapter guard is zero unless the timelock already owns it", async () => {
    await expect(readHandoffState(client({ guard: () => A(0), owners: [WALLET] }) as never, ctx)).rejects.toThrow(/Safe/i);
  });

  it("accepts a zero-guard vault already owned exactly by the timelock", async () => {
    const state = await readHandoffState(client({ guard: () => A(0), owners: [TIMELOCK] }) as never, ctx);
    expect(state.addresses.treasurySafe).toBeUndefined();
  });

  it("treats a vault without code as an EOA treasury", async () => {
    const state = await readHandoffState(client({ guard: () => A(0), vaultCode: false }) as never, ctx);
    expect(state.addresses.treasurySafe).toBeUndefined();
    expect((h.readVerificationSnapshot.mock.calls[0] as unknown[])[5]).toMatchObject({ eoaTreasury: true });
  });

  it("blocks a contract vault that cannot be read as a Safe (never assumed EOA)", async () => {
    await expect(readHandoffState(client({ guard: () => A(0), ownersThrows: true }) as never, ctx)).rejects.toThrow(/vault|Safe/i);
  });

  it("SHI-337: verifies the registered WorkOffers module and its selector bindings", async () => {
    const OFFERS = A(0x56);
    const seen = () => [
      (h.readVerificationSnapshot.mock.calls[0] as unknown[])[3] as { workOffers?: string },
      (b.readSelectorBindingCheck.mock.calls[0] as unknown[])[1] as { workOffers?: string },
    ].map((value) => value.workOffers);
    await readHandoffState(client({ workOffers: OFFERS }) as never, ctx);
    expect(seen()).toEqual([OFFERS, OFFERS]);

    // unreadable or absent: the shared snapshot reader decides, nothing is invented here
    for (const workOffers of [undefined, A(0)]) {
      h.readVerificationSnapshot.mockClear();
      b.readSelectorBindingCheck.mockClear();
      await readHandoffState(client({ workOffers }) as never, ctx);
      expect(seen()).toEqual([undefined, undefined]);
    }
  });

  describe("SHI-337: status of the WorkOffers module", () => {
    const HUB = A(0x61);
    const OFFERS = A(0x56);
    const withHub = { ...ctx, coordinationLayerFactory: A(0x70), modules: { ...modules, requestHub: HUB } as never };
    /** `last`: what the factory deployed last for each caller. */
    const status = async (last: Record<string, readonly string[]>, o: Parameters<typeof client>[0] = { workOffers: A(0) }, context: object = withHub) => {
      const base = client(o);
      const c = {
        ...base,
        readContract: vi.fn(async (call: { functionName: string; args?: string[] }) => {
          if (call.functionName !== "lastDeploymentByCaller") return base.readContract(call);
          const value = last[call.args![0]];
          if (!value) throw new Error("rpc down");
          return value;
        }),
      };
      return (await readHandoffState(c as never, context as never)).workOffers;
    };

    it("is registered, or left undecided when the registry cannot be read", async () => {
      expect(await status({}, { workOffers: OFFERS })).toEqual({ status: "registered", address: OFFERS });
      expect(await status({}, {})).toBeUndefined();
    });

    it("is interrupted when the factory deployed one together with this community's RequestHub, for the wallet or the creator", async () => {
      expect(await status({ [WALLET]: [HUB, A(0x62), A(0x63), OFFERS] })).toEqual({ status: "interrupted", address: OFFERS });
      const other = { ...withHub, formerAdmin: CREATOR_ADDR };
      expect(await status({ [CREATOR_ADDR]: [HUB.toUpperCase().replace("0X", "0x"), A(0x62), A(0x63), OFFERS] }, undefined, other)).toEqual({ status: "interrupted", address: OFFERS });
    });

    it("is absent when the factory does not prove it: another community, an old layer, or an unreadable factory", async () => {
      expect(await status({ [WALLET]: [A(0x64), A(0x62), A(0x63), OFFERS] })).toEqual({ status: "absent" });
      expect(await status({ [WALLET]: [HUB, A(0x62), A(0x63), A(0)] })).toEqual({ status: "absent" });
      expect(await status({})).toEqual({ status: "absent" });
      expect(await status({ [WALLET]: [A(0), A(0), A(0), OFFERS] }, undefined, { ...withHub, modules })).toEqual({ status: "absent" });
    });
  });

  it("SHI-337: lists the arbitrators that are unset or unreadable, of the modules the community has", async () => {
    const OFFERS = A(0x56);
    const DISPUTES = A(0x57);
    const COHORTS = A(0x58);
    const unset = async (answers: Record<string, string>, workOffers = OFFERS, present: object = { commerceDisputes: DISPUTES, investmentCohortManager: COHORTS }) => {
      const base = client({ workOffers });
      const c = {
        ...base,
        readContract: vi.fn(async (call: { functionName: string; address: string }) => {
          if (call.functionName !== "arbitrator") return base.readContract(call);
          if (!answers[call.address]) throw new Error("rpc down");
          return answers[call.address];
        }),
      };
      return (await readHandoffState(c as never, { ...ctx, coordinationLayerFactory: A(0x70), modules: { ...modules, ...present } as never })).unsetArbitrators;
    };
    expect(await unset({ [DISPUTES]: A(9), [COHORTS]: A(9), [OFFERS]: A(9) })).toEqual([]);
    expect(await unset({ [DISPUTES]: A(0), [COHORTS]: A(0), [OFFERS]: A(0) })).toEqual(["commerce", "investment", "workOffers"]);
    expect(await unset({ [DISPUTES]: A(9), [COHORTS]: A(9) })).toEqual(["workOffers"]);
    expect(await unset({}, A(0), {})).toEqual([]);
  });

  it("asks the shared reader to probe the minter role and the registry admin facts", async () => {
    await readHandoffState(client() as never, ctx);
    expect((h.readVerificationSnapshot.mock.calls[0] as unknown[])[4]).toMatchObject({ checkMinter: true, checkApprover: true });
  });

  it("final proof also probes the original creator and fails while the creator keeps authority", async () => {
    const result = await verifyGovernanceHandoff(client() as never, { ...ctx, formerAdmin: CREATOR_ADDR as `0x${string}` });
    expect(result.passed).toBe(false);
    expect(result.failed[0].label).toMatch(/Former admin/);
    const probed = h.readVerificationSnapshot.mock.calls.map((c) => (c[4] as { deployer: string }).deployer);
    expect(probed).toEqual(expect.arrayContaining([WALLET, CREATOR_ADDR]));
  });

  it("final proof fails closed when the creator cannot be identified", async () => {
    const result = await verifyGovernanceHandoff(client() as never, { ...ctx, formerAdmin: null });
    expect(result.passed).toBe(false);
  });

  it("preflight includes the selector-binding check and blocks on a mismatch", async () => {
    b.readSelectorBindingCheck.mockResolvedValueOnce({ key: "ACCESS_SELECTOR_BINDINGS", label: "bindings", passed: false, failureReason: "TreasuryAdapter.setTokenAllowed bound to PUBLIC_ROLE" } as never);
    const state = await readHandoffState(client() as never, ctx);
    expect(state.wiringChecks.find((c) => c.key === ("ACCESS_SELECTOR_BINDINGS" as never))?.passed).toBe(false);
    expect(b.readSelectorBindingCheck.mock.calls[0][2]).toEqual({ timelockMustHoldAdmin: false });
  });

  it("final proof enforces the bindings (with the timelock holding ADMIN) and fails when they are wrong", async () => {
    b.readSelectorBindingCheck.mockResolvedValueOnce({ key: "ACCESS_SELECTOR_BINDINGS", label: "bindings", passed: false, failureReason: "bound to PUBLIC_ROLE" } as never);
    const result = await verifyGovernanceHandoff(client() as never, ctx);
    expect(result.passed).toBe(false);
    expect(b.readSelectorBindingCheck.mock.calls[0][2]).toEqual({ timelockMustHoldAdmin: true });
  });

  it("probes pending ADMIN grants of the wallet and of the creator in the final proof", async () => {
    await verifyGovernanceHandoff(client() as never, { ...ctx, formerAdmin: CREATOR_ADDR as `0x${string}` });
    for (const call of h.readVerificationSnapshot.mock.calls) expect(call[4]).toMatchObject({ checkAdminGrant: true });
  });
});
