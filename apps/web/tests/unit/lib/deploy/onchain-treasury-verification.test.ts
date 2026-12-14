import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readVerificationSnapshot } from "../../../../lib/deploy/onchain";
import { treasuryGuardianAddresses } from "../../../../lib/deploy/initialization";

const REGISTRY = "0x1000000000000000000000000000000000000001";
const ACCESS_MANAGER = "0x1000000000000000000000000000000000000003";
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const SAFE = addr(0x51);
const GUARD = addr(0x52);
const TIMELOCK = addr(0x66);
const DEPLOYER = addr(0xd1);
const FOUNDER = addr(0xf1);
const ADAPTER = addr(0x53);
const TOKEN = addr(0x54);
const HELPER = addr(0x55);

const MODULES = {
  requestHub: addr(0x11),
  engagementsManager: addr(0x12),
  positionManager: addr(0x13),
  credentialManager: addr(0x14),
  investmentCohortManager: addr(0x15),
  valuableActionRegistry: addr(0x16),
  verifierPowerToken: addr(0x17),
  revenueRouter: addr(0x18),
  marketplace: addr(0x19),
  treasuryVault: SAFE,
};
const RUN = {
  treasurySafe: SAFE,
  treasuryGuard: GUARD,
  treasuryAdapter: ADAPTER,
  communityToken: TOKEN,
  safeHandoffHelper: HELPER,
  timelock: TIMELOCK,
  accessManager: ACCESS_MANAGER,
} as any;

type Overrides = Partial<{
  failEngagementsRole: boolean;
  failRegistryAdmin: boolean;
  routerTreasury: string;
  tokenTreasury: string;
  vault: string;
  guardTimelock: string;
  guardCodehash: string;
  guardHelper: string;
  guardians: Record<string, boolean>;
}>;

async function expectedHelperHash() {
  const helper = (await import("../../../../lib/deploy/bundled-contracts/SafeHandoffHelper.json")) as any;
  const { keccak256 } = await import("viem");
  return keccak256((helper.default ?? helper).deployedBytecode);
}

function client(o: Overrides, helperHash: string) {
  return {
    getBytecode: vi.fn(async () => undefined),
    getStorageAt: vi.fn(async () => undefined),
    readContract: vi.fn(async ({ functionName, args, address }: any) => {
      if (functionName === "getCommunityModules") return { ...MODULES, treasuryVault: o.vault ?? SAFE };
      if (functionName === "authority") return ACCESS_MANAGER;
      if (functionName === "hasRole") {
        const [roleId, who] = args;
        if (o.failEngagementsRole && who === MODULES.engagementsManager && String(roleId) === "3") throw new Error("rpc down");
        if (o.guardians && String(roleId) === "18" && who in o.guardians) return [o.guardians[who], 0];
        return [true, 0];
      }
      if (functionName === "communityInitialized" || functionName === "communityActive") return true;
      if (functionName === "communityTreasuries") return o.routerTreasury ?? SAFE;
      if (functionName === "treasury") return o.tokenTreasury ?? SAFE;
      if (functionName === "guard") return GUARD;
      if (functionName === "timelock") return o.guardTimelock ?? TIMELOCK;
      if (functionName === "handoffHelperCodehash") return o.guardCodehash ?? helperHash;
      if (functionName === "handoffHelper") return o.guardHelper ?? HELPER;
      if (functionName === "communityAdmins" || functionName === "communityAdminCount") {
        if (o.failRegistryAdmin) throw new Error("rpc down");
        return functionName === "communityAdmins" ? address === REGISTRY && args[1] === TIMELOCK : 1n;
      }
      if (functionName === "MEMBER_COURSE") return "0x".padEnd(66, "0");
      if (functionName === "getCourse") return { verifier: TIMELOCK, active: true, exists: true };
      if (functionName === "isMember") return true;
      if (functionName === "totalSupply") return 1n;
      throw new Error(`unexpected ${functionName}`);
    }),
  } as any;
}

describe("readVerificationSnapshot treasury facts (fail closed + Hardhat parity)", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_COMMUNITY_REGISTRY", REGISTRY));
  afterEach(() => vi.unstubAllEnvs());

  it("expects a Safe unless the EOA treasury was chosen, and reports none when the run recorded none", async () => {
    const hash = await expectedHelperHash();
    const safeRun = await readVerificationSnapshot(client({}, hash), 84532, 3, { ...RUN, treasurySafe: undefined, treasuryGuard: undefined });
    expect(safeRun.treasuryExpected).toBe(true);
    expect(safeRun.treasury).toBeUndefined();
    const eoaRun = await readVerificationSnapshot(client({}, hash), 84532, 3, undefined, undefined, { eoaTreasury: true });
    expect(eoaRun.treasuryExpected).toBe(false);
  });

  it("marks a role read that failed as unreadable instead of omitting it silently", async () => {
    const hash = await expectedHelperHash();
    const snapshot = await readVerificationSnapshot(client({ failEngagementsRole: true }, hash), 84532, 3, RUN);
    expect(snapshot.roles.vaIssuerEngagements).toBeUndefined();
    expect(snapshot.unreadable).toContain("vaIssuerEngagements");
  });

  it("marks a registry admin read that failed as unreadable", async () => {
    const hash = await expectedHelperHash();
    const snapshot = await readVerificationSnapshot(client({ failRegistryAdmin: true }, hash), 84532, 3, RUN, { deployer: DEPLOYER, timelock: TIMELOCK } as any);
    expect(snapshot.registryAdmin).toBeUndefined();
    expect(snapshot.unreadable).toContain("registryAdmin");
  });

  it("passes the parity facts when everything points at the Safe, the guard is bound and pinned, and guardians hold the role", async () => {
    const hash = await expectedHelperHash();
    const snapshot = await readVerificationSnapshot(client({}, hash), 84532, 3, RUN, { deployer: DEPLOYER, timelock: TIMELOCK } as any, { guardians: [FOUNDER] });
    expect(snapshot.treasury).toMatchObject({
      consumersAreSafe: { registryVault: true, revenueRouter: true, communityToken: true },
      guardBoundToTimelock: true,
      guardPinsHelper: true,
      missingGuardians: [],
    });
  });

  it("flags a consumer that is not the Safe, a guard bound elsewhere, a swapped helper pin and a missing guardian", async () => {
    const hash = await expectedHelperHash();
    const snapshot = await readVerificationSnapshot(
      client(
        {
          vault: addr(0x77),
          routerTreasury: addr(0x78),
          tokenTreasury: addr(0x79),
          guardTimelock: addr(0x7a),
          guardCodehash: `0x${"11".repeat(32)}`,
          guardians: { [FOUNDER]: false },
        },
        hash,
      ),
      84532,
      3,
      RUN,
      { deployer: DEPLOYER, timelock: TIMELOCK } as any,
      { guardians: [FOUNDER] },
    );
    expect(snapshot.treasury).toMatchObject({
      consumersAreSafe: { registryVault: false, revenueRouter: false, communityToken: false },
      guardBoundToTimelock: false,
      guardPinsHelper: false,
      missingGuardians: [FOUNDER],
    });
  });
});

describe("treasury guardians follow the authority mode (deployer must not keep the role after governance handoff)", () => {
  const config = { founderWalletsCsv: FOUNDER } as any;
  it("admin-managed: the deployer and every founder", () => {
    expect(treasuryGuardianAddresses({ ...config, authorityMode: "admin_managed" }, DEPLOYER)).toEqual([DEPLOYER, FOUNDER]);
  });
  it("governance-managed: an unlisted deployer is never a guardian", () => {
    expect(treasuryGuardianAddresses({ ...config, authorityMode: "governance_managed" }, DEPLOYER)).toEqual([FOUNDER]);
  });
});

describe("zero treasury guardians", () => {
  it("flags a run that configured none, and stays silent when the expected list is unknown", async () => {
    const hash = await expectedHelperHash();
    const run = { deployer: DEPLOYER, timelock: TIMELOCK } as any;
    const none = await readVerificationSnapshot(client({}, hash), 84532, 3, RUN, run, { guardians: [] });
    const unknown = await readVerificationSnapshot(client({}, hash), 84532, 3, RUN, run, {});
    expect(none?.treasury?.noGuardians).toBe(true);
    expect(unknown?.treasury?.noGuardians).toBe(false);
  });
});
