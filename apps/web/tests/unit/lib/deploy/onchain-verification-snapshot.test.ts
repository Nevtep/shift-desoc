import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HttpRequestError, keccak256, stringToBytes, toFunctionSelector } from "viem";

import { getContractAddress } from "../../../../lib/contracts";
import { readVerificationSnapshot } from "../../../../lib/deploy/onchain";
import { evaluateVerificationSnapshot } from "../../../../lib/deploy/verification";
import { BROKEN_PAIRS, PAIRS, wiredJury, grantLogs } from "./community-binding-fixture";

const ZERO = "0x0000000000000000000000000000000000000000";
const REGISTRY = "0x1000000000000000000000000000000000000001";
const ACCESS_MANAGER = "0x1000000000000000000000000000000000000003";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;

const FULL_MODULES = {
  requestHub: addr(0x11),
  engagementsManager: addr(0x12),
  positionManager: addr(0x13),
  credentialManager: addr(0x14),
  investmentCohortManager: addr(0x15),
  valuableActionRegistry: addr(0x16),
  verifierPowerToken: addr(0x17),
  revenueRouter: addr(0x18),
  marketplace: addr(0x19)
};

const ZERO_MODULES = Object.fromEntries(Object.keys(FULL_MODULES).map((key) => [key, ZERO]));

function client(modules: Record<string, string>) {
  return {
    readContract: vi.fn(async ({ address, functionName }: any) => {
      if (functionName === "getCommunityModules") return modules;
      if (functionName === "authority") return ACCESS_MANAGER;
      if (functionName === "hasRole") return [true, 0];
      if (functionName === "communityInitialized" || functionName === "communityActive") return true;
      if (functionName === "communityTreasuries") return addr(0x99);
      throw new Error(`unexpected ${functionName} on ${address}`);
    })
  } as any;
}

function callsToZero(publicClient: any) {
  return publicClient.readContract.mock.calls.filter(([call]: any[]) => call.address === ZERO);
}

describe("readVerificationSnapshot registry module checks", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_COMMUNITY_REGISTRY", REGISTRY);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects naming the module and community id when the registry has no modules, without calling the zero address", async () => {
    const publicClient = client(ZERO_MODULES);

    await expect(readVerificationSnapshot(publicClient, 84532, 6)).rejects.toThrow(
      "Community 6 has no module registered for verifierPowerToken: the registry wiring step did not complete"
    );
    expect(callsToZero(publicClient)).toHaveLength(0);
  });

  it("rejects when only verifierPowerToken is unregistered", async () => {
    const publicClient = client({ ...FULL_MODULES, verifierPowerToken: ZERO });

    await expect(readVerificationSnapshot(publicClient, 84532, 7)).rejects.toThrow(
      "Community 7 has no module registered for verifierPowerToken"
    );
    expect(callsToZero(publicClient)).toHaveLength(0);
  });

  it.each(["requestHub", "valuableActionRegistry"] as const)("rejects when %s is unregistered", async (name) => {
    const publicClient = client({ ...FULL_MODULES, [name]: ZERO });

    await expect(readVerificationSnapshot(publicClient, 84532, 8)).rejects.toThrow(
      `Community 8 has no module registered for ${name}`
    );
    expect(callsToZero(publicClient)).toHaveLength(0);
  });

  it("still falls back to run-scoped addresses for modules the registry omits", async () => {
    const publicClient = client({ ...FULL_MODULES, marketplace: ZERO });

    const snapshot = await readVerificationSnapshot(publicClient, 84532, 9, { marketplace: addr(0x77) } as any);

    expect(snapshot.communityId).toBe(9);
    expect(snapshot.vptInitialized).toBe(true);
  });

  it("reads a fully wired community", async () => {
    const snapshot = await readVerificationSnapshot(client(FULL_MODULES), 84532, 10);

    expect(snapshot.vptInitialized).toBe(true);
    expect(snapshot.marketplaceActive).toBe(true);
  });

  it("SHI-236: reads the member type and the deployer membership when the deployer is probed", async () => {
    const deployer = addr(0xd1);
    const publicClient = {
      readContract: vi.fn(async ({ functionName, args }: any) => {
        if (functionName === "getCommunityModules") return FULL_MODULES;
        if (functionName === "authority") return ACCESS_MANAGER;
        if (functionName === "hasRole") return [false, 0];
        if (functionName === "communityInitialized" || functionName === "communityActive") return true;
        if (functionName === "communityTreasuries") return addr(0x99);
        if (functionName === "MEMBER_COURSE") return "0x".padEnd(66, "0");
        if (functionName === "getCourse") return { verifier: deployer, active: true, exists: true };
        if (functionName === "isMember") return args[0] === deployer;
        throw new Error(`unexpected ${functionName}`);
      })
    } as any;

    const snapshot = await readVerificationSnapshot(publicClient, 84532, 11, { timelock: addr(0x66) } as any, {
      deployer,
      timelock: addr(0x66)
    });

    expect(snapshot.membership).toEqual({ typeDefined: true, deployerIsMember: true });
  });
});

describe("SHI-337: readVerificationSnapshot community of every module", () => {
  const OFFERS = addr(0x51);
  const INVITES = addr(0x52);
  const OTHER_REGISTRY = addr(0x53);
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_COMMUNITY_REGISTRY", REGISTRY);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** `ids` and `registries` override what one module answers; null fails the read. */
  async function bindingOf(o: { ids?: Record<string, bigint | null>; registries?: Record<string, string>; invites?: string | null } = {}) {
    const base = client({ ...FULL_MODULES, treasuryAdapter: addr(0x1a) });
    const publicClient = {
      readContract: vi.fn(async (call: any) => {
        if (call.functionName === "extensionModules") {
          if (call.args[1] === keccak256(stringToBytes("workOffers"))) return OFFERS;
          if (o.invites === null) throw new Error("rpc down");
          return o.invites ?? INVITES;
        }
        if (call.functionName === "communityId") {
          const id = o.ids?.[call.address];
          if (id === null) throw new Error("rpc down");
          return id ?? 10n;
        }
        if (call.functionName === "communityRegistry") return o.registries?.[call.address] ?? getContractAddress("communityRegistry", 84532);
        return base.readContract(call);
      })
    } as any;
    return (await readVerificationSnapshot(publicClient, 84532, 10, { treasuryGuard: addr(0x1b) } as any)).communityBinding;
  }

  it("passes when every module serves the registered community", async () => {
    expect(await bindingOf()).toEqual({ ok: true });
    expect(await bindingOf({ invites: ZERO })).toEqual({ ok: true });
  });

  it.each([
    ["Engagements", FULL_MODULES.engagementsManager],
    ["TreasuryAdapter", addr(0x1a)],
    ["TreasuryPolicyGuard", addr(0x1b)],
    ["InvestmentCohortManager", FULL_MODULES.investmentCohortManager],
    ["WorkOffers", OFFERS],
    ["MembershipInvites", INVITES]
  ])("fails when %s serves another community", async (name, address) => {
    expect(await bindingOf({ ids: { [address]: 9n } })).toEqual({ ok: false, reason: `${name} belongs to community 9` });
  });

  it("fails when a module uses another registry, and when a module or its registration cannot be read", async () => {
    expect((await bindingOf({ registries: { [OFFERS]: OTHER_REGISTRY } }))?.reason).toMatch(/WorkOffers uses registry/);
    expect((await bindingOf({ ids: { [OFFERS]: null } }))?.reason).toMatch(/WorkOffers could not be read/);
    expect((await bindingOf({ invites: null }))?.reason).toMatch(/MembershipInvites could not be read/);
  });
});

describe("readVerificationSnapshot commerce wiring", () => {
  const TOKEN = addr(0x21);
  const DISPUTES = addr(0x22);
  const ARBITRATOR = addr(0x23);
  const modules = { ...FULL_MODULES, commerceDisputes: DISPUTES, storeCatalog: addr(0x24), housingManager: addr(0x25), treasuryAdapter: addr(0x26) };

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_COMMUNITY_REGISTRY", REGISTRY);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const reader = (wired: boolean, routerIsToken: boolean | Error = false) => {
    const base = client(modules);
    const fallback = base.readContract.getMockImplementation()!;
    base.readContract.mockImplementation(async (call: any) => {
      if (call.functionName === "usdc") return TOKEN;
      if (call.functionName === "stockProviders") return wired;
      if (call.functionName === "supportedTokens") return wired && call.args[0] === TOKEN;
      if (call.functionName === "callAllowed") {
        return wired && call.address === modules.treasuryAdapter && call.args[0] === modules.revenueRouter
          && call.args[1] === toFunctionSelector("withdrawTreasury(address,uint256,address)");
      }
      if (call.functionName === "tokenAllowed") {
        if (routerIsToken instanceof Error) throw routerIsToken;
        return call.args[0] === modules.revenueRouter && routerIsToken;
      }
      if (call.functionName === "disputeReceiver") return wired ? modules.marketplace : ZERO;
      if (call.functionName === "arbitrator") return wired ? ARBITRATOR : ZERO;
      return fallback(call);
    });
    return base;
  };

  it.each([true, false])("reports the wiring read from chain (wired: %s)", async (wired) => {
    const snapshot = await readVerificationSnapshot(reader(wired), 84532, 1, undefined, undefined, { arbitrator: ARBITRATOR });
    expect(snapshot.commerce).toEqual({
      paymentTokenSet: true,
      paymentTokenRoutable: wired,
      treasuryCanCollect: wired,
      housingStockProvider: wired,
      disputeReceiverSet: wired,
      arbitratorSet: wired
    });
  });

  it.each([true, new Error("node down")])("does not report a registered withdrawal that the guard refuses (token: %s)", async (routerIsToken) => {
    const snapshot = await readVerificationSnapshot(reader(true, routerIsToken), 84532, 1, undefined, undefined, { arbitrator: ARBITRATOR });
    expect(snapshot.commerce?.treasuryCanCollect).toBe(false);
  });
});

describe("readVerificationSnapshot work offers (SHI-337)", () => {
  const OFFERS = addr(0x51);
  const ADAPTER = addr(0x52);
  const ARBITRATOR = addr(0x53);
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_COMMUNITY_REGISTRY", REGISTRY);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function reader(chain: { registered: string | Error; allowed?: boolean; arbitrator?: string }) {
    const base = client({ ...FULL_MODULES, treasuryAdapter: ADAPTER });
    const fallback = base.readContract.getMockImplementation()!;
    base.readContract.mockImplementation(async (call: any) => {
      if (call.functionName === "extensionModules") {
        if (chain.registered instanceof Error) throw chain.registered;
        return call.args[1] === keccak256(stringToBytes("workOffers")) ? chain.registered : ZERO;
      }
      if (call.functionName === "callAllowed") {
        return call.address === ADAPTER && call.args[0] === OFFERS
          && call.args[1] === toFunctionSelector("publish(uint256,address,uint256,uint32,address,string)") && Boolean(chain.allowed);
      }
      if (call.functionName === "tokenAllowed") return false;
      if (call.functionName === "arbitrator" && call.address === OFFERS) return chain.arbitrator ?? ZERO;
      return fallback(call);
    });
    return base;
  }
  const read = (chain: Parameters<typeof reader>[0], run?: object, expectations?: object) =>
    readVerificationSnapshot(reader(chain), 84532, 1, run as any, undefined, expectations as any).then((s) => s.workOffers);

  it("reads the registration, the treasury call and the configured arbitrator from chain", async () => {
    const wired = { registered: OFFERS, allowed: true, arbitrator: ARBITRATOR };
    expect(await read(wired, { workOffers: OFFERS }, { workOffersArbitrator: ARBITRATOR })).toEqual({
      registered: true,
      treasuryCallAllowed: true,
      arbitratorSet: true
    });
    expect(await read(wired, { workOffers: OFFERS })).toEqual({ registered: true, treasuryCallAllowed: true });
    expect(await read({ registered: ZERO }, { workOffers: OFFERS }, { workOffersArbitrator: ARBITRATOR })).toEqual({
      registered: false,
      treasuryCallAllowed: false,
      arbitratorSet: false
    });
  });

  it("fails when another address is registered, and when the registry cannot be read", async () => {
    expect((await read({ registered: addr(0x99), allowed: true }, { workOffers: OFFERS }))?.registered).toBe(false);
    expect((await read({ registered: new Error("rpc down") }))?.registered).toBe(false);
  });

  it("uses the registered module when the run does not know it, and checks nothing for a community without one", async () => {
    expect(await read({ registered: OFFERS, allowed: true })).toEqual({ registered: true, treasuryCallAllowed: true });
    expect(await read({ registered: ZERO })).toBeUndefined();
  });
});

describe("readVerificationSnapshot jury randomness (SHI-348)", () => {
  const PROVIDER = addr(0x61);
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_COMMUNITY_REGISTRY", REGISTRY);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const SETTER = toFunctionSelector("setJuryRandomness(address)").slice(2);
  function read(o: { run?: object; code?: string | Error; overrides?: Record<string, unknown> } = {}) {
    const base = client(FULL_MODULES);
    const fallback = base.readContract.getMockImplementation()!;
    const jury = wiredJury({ engagements: FULL_MODULES.engagementsManager, juryRandomness: PROVIDER });
    base.readContract.mockImplementation(async (call: any) => {
      if (o.overrides && call.functionName in o.overrides) return o.overrides[call.functionName];
      return jury(call.functionName, call.args) ?? fallback(call);
    });
    base.getBlockNumber = async () => 10n;
    base.getContractEvents = async () => grantLogs([addr(0x99)], addr(0x43));
    base.getTransactionReceipt = async () => ({ contractAddress: ACCESS_MANAGER });
    base.getBytecode = async () => {
      if (o.code instanceof Error) throw o.code;
      return o.code ?? `0x1234${SETTER}`;
    };
    return readVerificationSnapshot(base, 84532, 1, o.run as any).then((snapshot) => snapshot.juryRandomness);
  }

  it("finds the provider through Engagements, so the handoff page checks it without the records of the run", async () => {
    expect(await read()).toEqual({ provider: [], network: [], roles: [] });
    expect((await read({ overrides: { juryRandomness: ZERO } }))?.provider).not.toEqual([]);
    expect((await read({ run: { juryRandomness: addr(0x62) } }))?.provider).not.toEqual([]);
  });

  it("checks nothing only when the code of Engagements proves that it predates the provider", async () => {
    expect(await read({ code: "0x1234" })).toBeUndefined();
    expect(await read({ code: "0x1234", run: { juryRandomness: PROVIDER } })).toBeDefined();
    expect(await read({ code: new Error("rpc down") })).toBeDefined();
  });
});

describe("SHI-348: readVerificationSnapshot access wiring", () => {
  const PROVIDER = addr(0x61);
  const MANAGER_OF_JURIES = addr(0x63);
  const DEPLOYER = addr(0x42);
  const PROPOSER = `0x${"11".repeat(32)}`;
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_COMMUNITY_REGISTRY", REGISTRY);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function read(override: (call: any) => unknown = () => undefined) {
    const modules = { ...FULL_MODULES, verifierManager: MANAGER_OF_JURIES };
    const base = client(modules);
    const fallback = base.readContract.getMockImplementation()!;
    const wired = wiredJury({ ...modules, engagements: FULL_MODULES.engagementsManager, juryRandomness: PROVIDER } as never);
    base.readContract.mockImplementation(async (call: any) => {
      if (call.functionName === "PROPOSER_ROLE") return PROPOSER;
      if (call.functionName.endsWith("_ROLE")) return `0x${"00".repeat(32)}`;
      return override(call) ?? wired(call.functionName, call.args) ?? fallback(call);
    });
    base.getBlockNumber = async () => 10n;
    base.getContractEvents = async () => grantLogs([addr(0x99)], addr(0x43));
    base.getTransactionReceipt = async () => ({ contractAddress: ACCESS_MANAGER });
    base.getBytecode = async () => "0x1234";
    return readVerificationSnapshot(base, 84532, 1, undefined, { deployer: DEPLOYER, timelock: addr(0x43), governor: addr(0x44) });
  }

  it("reads the functions of the registered modules and of the provider Engagements uses", async () => {
    expect((await read()).accessWiring).toEqual([]);
    for (const [target, signature, message] of [
      [MANAGER_OF_JURIES, "drawJury(uint256,uint256)", /verifierManager\.drawJury/],
      [PROVIDER, "request(uint256,uint256)", /juryRandomness\.request/],
      [FULL_MODULES.engagementsManager, "assignJury(uint256,uint256)", /engagements\.assignJury/]
    ] as const) {
      const snapshot = await read((call) =>
        call.functionName === "getTargetFunctionRole" && call.args[0] === target && call.args[1] === toFunctionSelector(signature) ? 0n : undefined
      );
      expect(snapshot.accessWiring?.join()).toMatch(message);
    }
  });

  it("names the timelock roles of the deployer that the design does not give it", async () => {
    const holders = (held: boolean) => (call: any) =>
      call.functionName === "hasRole" && call.address === addr(0x43) ? call.args[0] === PROPOSER && (held || call.args[1] !== DEPLOYER) : undefined;
    expect((await read(holders(true))).authority?.timelockRoles?.deployerOtherRoles).toEqual(["PROPOSER_ROLE"]);
    expect((await read(holders(false))).authority?.timelockRoles?.deployerOtherRoles).toEqual([]);
  });
});

describe("SHI-348: VERIFY and the handoff page read who holds each role", () => {
  const [DEPLOYER, TIMELOCK, GOVERNOR, STRANGER, FORMER, COORDINATOR] = [0x42, 0x43, 0x44, 0x45, 0x46, 0x47].map(addr);
  const ids = Object.fromEntries(["DEFAULT_ADMIN_ROLE", "PROPOSER_ROLE", "EXECUTOR_ROLE", "CANCELLER_ROLE"].map((name, i) => [name, `0x${String(i).repeat(64)}`]));
  const modules = { ...Object.fromEntries([...new Set(PAIRS.map((pair) => pair.holder))].map((key, i) => [key, addr(0x200 + i)])), ...FULL_MODULES } as Record<string, string>;
  const holders: Record<string, string> = { ...modules, engagements: FULL_MODULES.engagementsManager, timelock: TIMELOCK };
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_COMMUNITY_REGISTRY", REGISTRY));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  function chain(override: (call: any) => unknown = () => undefined, history: string[] | Error = []) {
    const base = client(modules);
    const fallback = base.readContract.getMockImplementation()!;
    const wired = wiredJury({ ...holders, juryRandomness: addr(0x61) } as never);
    base.readContract.mockImplementation(async (call: any) => {
      const own = override(call);
      if (own !== undefined) return own;
      if (call.address === TIMELOCK) {
        return ids[call.functionName] ?? (call.args[1] === GOVERNOR && call.args[0] !== ids.DEFAULT_ADMIN_ROLE);
      }
      return wired(call.functionName, call.args) ?? fallback(call);
    });
    base.getBlockNumber = async () => 10n;
    base.getContractEvents = async () => {
      if (history instanceof Error) throw history;
      return grantLogs([addr(0x99), ...history], TIMELOCK);
    };
    base.getTransactionReceipt = async () => ({ contractAddress: ACCESS_MANAGER });
    base.getBytecode = async () => "0x1234";
    return base;
  }
  const read = (c: any, probe: object = {}) =>
    readVerificationSnapshot(c, 84532, 1, undefined, { deployer: DEPLOYER, timelock: TIMELOCK, governor: GOVERNOR, bootstrapCoordinator: COORDINATOR, ...probe });
  const reason = (snapshot: any, key: string, mode: "admin_managed" | "governance_managed" = "governance_managed") =>
    evaluateVerificationSnapshot(snapshot, mode, { beforeHandoff: true }).find((check) => check.key === key)?.failureReason;

  it.each(BROKEN_PAIRS)("$who: $name $how", async (broken) => {
    const snapshot = await read(
      chain(({ functionName, address, args }) =>
        functionName === "hasRole" && address === ACCESS_MANAGER && args[0] === broken.role && args[1] === holders[broken.holder] ? broken.answer : undefined
      )
    );
    expect(snapshot.accessWiring).toEqual([broken.message]);
    for (const mode of ["admin_managed", "governance_managed"] as const) {
      expect(reason(snapshot, "ACCESS_SELECTOR_BINDINGS", mode)).toContain(broken.message);
    }
  });

  it("finds nobody else in a correct community, with and without the history", async () => {
    const c = (history: string[] | Error) =>
      chain(({ functionName, args }) => (functionName === "getAccess" && args[0] === 0n ? [[DEPLOYER, TIMELOCK, COORDINATOR].includes(args[1]) ? 1 : 0, 0, 0, 0] : undefined), history);
    expect((await read(c([DEPLOYER, TIMELOCK, GOVERNOR, COORDINATOR]))).otherAuthority).toEqual({ problems: [] });
    expect((await read(c(new Error("range too large")))).otherAuthority).toEqual({ problems: [], historyGap: expect.stringMatching(/refused/) });
  });

  it("names another wallet with each power", async () => {
    const admin = await read(chain(({ functionName, args }) => (functionName === "getAccess" && args[0] === 0n ? [args[1] === STRANGER ? 9e9 : 0, 0, 0, 0] : undefined), [STRANGER]));
    expect(reason(admin, "AUTHORITY_OTHER_HOLDERS")).toContain(`${STRANGER} holds ADMIN_ROLE`);
    for (const name of ["DEFAULT_ADMIN_ROLE", "PROPOSER_ROLE", "CANCELLER_ROLE"]) {
      const snapshot = await read(chain((call) => (call.address === TIMELOCK && call.functionName === "hasRole" && call.args[1] === STRANGER ? call.args[0] === ids[name] : undefined), [STRANGER]));
      expect(snapshot.otherAuthority?.problems).toEqual([expect.stringContaining(`${STRANGER} holds ${name}`)]);
    }
  });

  it("leaves to the steps of the handoff only the powers of the former admin that they revoke", async () => {
    const holdsAll = chain(({ functionName, address, args }) => {
      if (functionName === "getAccess" && args[0] === 0n) return [args[1] === FORMER ? 1 : 0, 0, 0, 0];
      return address === TIMELOCK && functionName === "hasRole" && args[1] === FORMER ? true : undefined;
    }, [FORMER]);
    const names = (await read(holdsAll, { formerAdmin: FORMER })).otherAuthority?.problems.map((problem) => /holds (\w+)/.exec(problem)?.[1]);
    expect(names).toEqual(["PROPOSER_ROLE", "CANCELLER_ROLE"]);
  });

  it("finds no problem through a node that accepts 40 requests per second, and fails when it answers none of some kind", async () => {
    vi.useFakeTimers();
    const limited = () => new HttpRequestError({ url: "http://node", status: 429 });
    const run = async (c: any) => {
      const done = read(c);
      await vi.runAllTimersAsync();
      return done;
    };
    const accepted: number[] = [];
    const busy = await run(
      chain(() => {
        if (accepted.filter((at) => Date.now() - at < 1000).length >= 40) throw limited();
        accepted.push(Date.now());
        return undefined;
      })
    );
    expect(busy).toMatchObject({ accessWiring: [], otherAuthority: { problems: [] }, unansweredReads: 0 });
    const dead = await run(
      chain(({ functionName }) => {
        if (functionName === "isTargetClosed") throw limited();
        return undefined;
      })
    );
    // SHI-348: every query of events is limited and the rest answers: only the history is missing, and it blocks
    const noEvents = chain();
    noEvents.getContractEvents = async () => {
      throw limited();
    };
    const blind = await run(noEvents);
    expect(blind).toMatchObject({ unansweredReads: 0, accessWiring: [], otherAuthority: { problems: [], historyGap: expect.stringMatching(/did not answer/) } });
    expect(reason(blind, "AUTHORITY_OTHER_HOLDERS", "admin_managed")).toMatch(/could not be read|did not answer.*try again or use another RPC/i);
    expect(dead.unansweredReads).toBeGreaterThan(0);
    expect(reason(dead, "CHAIN_READS")).toMatch(/Try again/);
    expect(reason(dead, "ACCESS_SELECTOR_BINDINGS")).toMatch(/did not answer/);
    expect(reason(dead, "ACCESS_SELECTOR_BINDINGS")).not.toMatch(/is closed in the/);
  });
});

describe("readVerificationSnapshot admin approver role (SHI-327)", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_COMMUNITY_REGISTRY", REGISTRY);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([true, false])("reports whether the deployer holds role 16 (held: %s)", async (held) => {
    const DEPLOYER = addr(0x42);
    const publicClient = client(FULL_MODULES);
    const fallback = publicClient.readContract.getMockImplementation()!;
    publicClient.readContract.mockImplementation(async (call: any) => {
      if (call.functionName === "hasRole") return [call.args[0] === 16n ? held : true, 0];
      if (call.functionName === "DEFAULT_ADMIN_ROLE") return `0x${"00".repeat(32)}`;
      try {
        return await fallback(call);
      } catch {
        return false;
      }
    });

    const snapshot = await readVerificationSnapshot(publicClient, 84532, 1, undefined, {
      deployer: DEPLOYER,
      timelock: addr(0x43)
    });

    expect(snapshot.adminApprover).toEqual({ held, accessManager: ACCESS_MANAGER, account: DEPLOYER });
  });
});
