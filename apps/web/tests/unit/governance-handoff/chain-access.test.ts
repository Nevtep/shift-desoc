import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readHandoffState, verifyGovernanceHandoff } from "../../../lib/governance-handoff/chain";
import { evaluatePreconditions } from "../../../lib/governance-handoff/plan";
import { BROKEN_PAIRS, PAIRS, boundTo, grantLogs, wiredJury } from "../lib/deploy/community-binding-fixture";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const [MANAGER, REGISTRY, WALLET, TIMELOCK, GOVERNOR, STRANGER, VAULT, ZERO] = [1, 2, 0xa1, 3, 4, 0xbad, 0x51, 0].map(A);
const holders: Record<string, `0x${string}`> = {
  ...Object.fromEntries([...new Set(PAIRS.map((pair) => pair.holder))].map((key, index) => [key, A(0x100 + index)])),
  timelock: TIMELOCK,
};
const modules = {
  ...holders, engagementsManager: holders.engagements, accessManager: MANAGER, membershipToken: A(0x21), governor: GOVERNOR,
  requestHub: A(0x22), verifierPowerToken: A(0x23), treasuryAdapter: A(0x24), treasuryVault: VAULT, juryRandomness: A(0x25),
};
const ROLE_IDS = Object.fromEntries(["DEFAULT_ADMIN_ROLE", "PROPOSER_ROLE", "EXECUTOR_ROLE", "CANCELLER_ROLE"].map((name, i) => [name, `0x${String(i).repeat(64)}`]));

const context = {
  chainId: 84532, communityId: 7, wallet: WALLET, modules: modules as never, communityRegistry: REGISTRY, formerAdmin: WALLET,
};

/** A community that the wallet manages, with a treasury that is a wallet. */
function community(override: (call: any) => unknown = () => undefined, history: string[] | Error = []) {
  const wired = wiredJury(modules as never);
  return {
    getBytecode: vi.fn(async ({ address }: { address: string }) => (address === VAULT ? undefined : "0x1234")),
    getBlockNumber: vi.fn(async () => 10n),
    getContractEvents: vi.fn(async () => {
      if (history instanceof Error) throw history;
      return grantLogs([A(0x99), ...history], TIMELOCK);
    }),
    getTransactionReceipt: vi.fn(async () => ({ contractAddress: MANAGER })),
    readContract: vi.fn(async (call: any) => {
      const { address, functionName: name, args = [] } = call;
      const own = override(call);
      if (own !== undefined) return own;
      if (address === TIMELOCK && name in ROLE_IDS) return ROLE_IDS[name];
      if (address === TIMELOCK && name === "hasRole") return args[1] === GOVERNOR && args[0] !== ROLE_IDS.DEFAULT_ADMIN_ROLE;
      if (name === "getAccess" && args[0] === 0n) return [args[1] === WALLET ? 1 : 0, 0, 0, 0];
      if (name === "hasRole" && args[0] === 0n) return [args[1] === WALLET, 0];
      const known = boundTo(7n, REGISTRY)(name) ?? wired(name, args);
      if (known !== undefined) return known;
      if (name === "getCommunityModules") return modules;
      if (name === "authority") return MANAGER;
      if (name === "hasRole") return [true, 0];
      if (name === "getAccess") return [0, 0, 0, 0];
      if (name === "guard" || name === "extensionModules") return ZERO;
      if (["totalSupply", "balanceOf", "communityAdminCount"].includes(name)) return 1n;
      if (name === "communityAdmins") return args[1] === WALLET;
      if (name === "arbitrator" || name === "delegates" || name === "communityTreasuries") return WALLET;
      if (name === "getCourse") return { exists: true, verifier: WALLET };
      return true;
    }),
  };
}

/** SHI-348: the page with its real reader. */
async function blocked(...of: Parameters<typeof community>) {
  const state = await readHandoffState(community(...of) as never, context);
  const result = evaluatePreconditions(state, {} as never);
  return Object.fromEntries(result.items.filter((item) => item.status === "fail").map((item) => [item.id, item.detail]));
}

describe("SHI-348: the handoff page refuses to start", () => {
  beforeEach(() => void vi.stubEnv("NEXT_PUBLIC_COMMUNITY_REGISTRY", REGISTRY));
  afterEach(() => void vi.unstubAllEnvs());
  const ACCESS = "wiring:ACCESS_SELECTOR_BINDINGS";
  const OTHERS = "wiring:AUTHORITY_OTHER_HOLDERS";

  it("not for a correct wiring", async () => {
    const items = await blocked();
    expect(items).not.toHaveProperty([ACCESS]);
    expect(items).not.toHaveProperty([OTHERS]);
  });

  it.each(BROKEN_PAIRS)("when $who: $name $how", async (broken) => {
    const items = await blocked(({ functionName, address, args }) =>
      functionName === "hasRole" && address === MANAGER && args[0] === broken.role && args[1] === holders[broken.holder] ? broken.answer : undefined,
    );
    expect(items[ACCESS]).toContain(broken.message);
  });

  it("when another wallet would keep the powers of the timelock", async () => {
    const admin = await blocked(({ functionName, args }) => (functionName === "getAccess" && args[0] === 0n && args[1] === STRANGER ? [1, 0, 0, 0] : undefined), [STRANGER]);
    expect(admin[OTHERS]).toMatch(new RegExp(`${STRANGER} holds ADMIN_ROLE.*cast send`));
    const proposer = await blocked(
      ({ functionName, address, args }) => (functionName === "hasRole" && address === TIMELOCK && args[1] === STRANGER ? args[0] === ROLE_IDS.PROPOSER_ROLE : undefined),
      [STRANGER],
    );
    expect(proposer[OTHERS]).toContain(`${STRANGER} holds PROPOSER_ROLE`);
  });

  it("when the node does not say who was granted the roles, although the known accounts are correct", async () => {
    const items = await blocked(undefined, new Error("query not available"));
    expect(items[OTHERS]).toMatch(/grants .*\(the node refused .*\).*try again or use another RPC/i);
  });

  /** What the handoff leaves: the timelock holds ADMIN_ROLE and the registry, and the wallet nothing. */
  const governed = (stranger = false) => ({ functionName: name, address, args = [] }: any) => {
    if (name === "getAccess" && args[0] === 0n) return [args[1] === TIMELOCK || (stranger && args[1] === STRANGER) ? 1 : 0, 0, 0, 0];
    if (name === "hasRole" && address === MANAGER && args[0] === 0n) return [args[1] === TIMELOCK, 0];
    if (name === "hasRole" && address === MANAGER && args[1] === WALLET) return [false, 0];
    if (name === "communityAdmins") return args[1] === TIMELOCK;
    return undefined;
  };

  it("only warns in the final check when the handoff is done and the node does not serve the history", async () => {
    const verify = async (...of: Parameters<typeof community>) =>
      (await verifyGovernanceHandoff(community(...of) as never, context)).failed.map(({ key, failureReason }) => [key, failureReason]);
    const complete = await verify(governed());
    expect(await verify(governed(), new Error("query not available"))).toEqual(complete);
    expect(complete.map(([key]) => key)).not.toContain("AUTHORITY_OTHER_HOLDERS");
    // A wallet that keeps the powers still fails it
    expect((await verify(governed(true), [STRANGER])).map(([key]) => key)).toContain("AUTHORITY_OTHER_HOLDERS");
  });
});
