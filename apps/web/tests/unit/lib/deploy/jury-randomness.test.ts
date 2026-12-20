import { afterEach, describe, expect, it, vi } from "vitest";
import { toFunctionSelector } from "viem";

import { CHAINS } from "../../../../lib/chains/registry";
import { juryVrfNetwork, readJuryRandomnessProblems, requireJuryVrfNetwork } from "../../../../lib/deploy/jury-randomness";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const MANAGER = addr(1);
const ENGAGEMENTS = addr(2);
const PROVIDER = addr(3);
const STRANGER = addr(4);
const ZERO = addr(0);
const CHAIN = 84532;
const WRAPPER = CHAINS[84532].juryVrf!.wrapper;

type Chain = {
  provider?: string;
  authority?: string;
  wrapper?: string;
  confirmations?: number;
  code?: string;
  /** "role:account" -> getAccess since; a missing pair holds nothing */
  access?: Record<string, [number, number]>;
  selectorRoles?: Record<string, bigint>;
  /** Accounts in the RoleGranted history; the reason when the node does not serve it. */
  history?: string[] | string;
};

function client(o: Chain = {}) {
  const access = { [`15:${ENGAGEMENTS}`]: [5, 0], ...(o.access ?? { [`23:${ENGAGEMENTS}`]: [5, 0], [`24:${PROVIDER}`]: [5, 0] }) } as Record<string, [number, number]>;
  const roles = o.selectorRoles ?? {
    [toFunctionSelector("request(uint256,uint256)")]: 23n,
    [toFunctionSelector("assignJury(uint256,uint256)")]: 24n,
  };
  return {
    getBytecode: vi.fn(async () => o.code ?? "0x1234"),
    readContract: vi.fn(async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
      if (functionName === "juryRandomness") return o.provider ?? PROVIDER;
      if (functionName === "authority") return o.authority ?? MANAGER;
      if (functionName === "wrapper") return o.wrapper ?? WRAPPER;
      if (functionName === "confirmations") return o.confirmations ?? 100;
      if (functionName === "getTargetFunctionRole") return roles[args?.[1] as string] ?? 0n;
      if (functionName === "getAccess") {
        const [since, delay] = access[`${args?.[0]}:${args?.[1]}`] ?? [0, 0];
        return [since, delay, 0, 0];
      }
      throw new Error(`unexpected ${functionName}`);
    }),
  } as any;
}
const read = (o: Chain = {}, extra: object = {}) =>
  readJuryRandomnessProblems(client(o), {
    chainId: CHAIN,
    accessManager: MANAGER,
    engagements: ENGAGEMENTS,
    juryRandomness: PROVIDER,
    known: [STRANGER],
    grants: typeof o.history === "string" ? { accounts: () => [], gap: o.history } : { accounts: () => (o.history as string[]) ?? [ENGAGEMENTS, PROVIDER] },
    ...extra,
  });

afterEach(() => {
  document.cookie = "shift_locale=; max-age=0";
});

describe("jury randomness settings (SHI-348)", () => {
  it("has the wrapper of the four networks, with confirmations that Chainlink accepts", () => {
    const networks = Object.values(CHAINS).flatMap(({ id, juryVrf }) => (juryVrf ? [{ id, ...juryVrf }] : []));
    expect(Object.fromEntries(networks.map(({ id, wrapper }) => [id, wrapper]))).toEqual({
      8453: "0xb0407dbe851f8318bd31404A49e658143C982F23",
      84532: "0x7a1BaC17Ccc5b313516C5E16fb24f7659aA5ebed",
      42161: "0x14632CD5c12eC5875D41350B55e825c54406BaaB",
      421614: "0x29576aB8152A09b9DC634804e4aDE73dA1f3a3CC",
    });
    for (const network of networks) {
      expect(network.confirmations).toBeGreaterThan(0);
      expect(network.confirmations).toBeLessThanOrEqual(200);
    }
    expect(juryVrfNetwork(84532)).toMatchObject({ wrapper: WRAPPER, confirmations: 100 });
    expect(juryVrfNetwork(31337)).toBeUndefined();
  });

  it("refuses a chain without a wrapper, in the language of the reader", async () => {
    document.cookie = "shift_locale=en";
    await expect(requireJuryVrfNetwork(client(), 1)).rejects.toThrow(/Network 1 has no Chainlink VRF wrapper/);
    document.cookie = "shift_locale=es";
    await expect(requireJuryVrfNetwork(client(), 1)).rejects.toThrow(/La red 1 no tiene un wrapper de Chainlink VRF/);
  });

  it("refuses a wrapper without contract code", async () => {
    document.cookie = "shift_locale=en";
    await expect(requireJuryVrfNetwork(client({ code: "0x" }), CHAIN)).rejects.toThrow(new RegExp(`${WRAPPER} has no contract code`));
    await expect(requireJuryVrfNetwork(client(), CHAIN)).resolves.toMatchObject({ wrapper: WRAPPER });
  });
});

describe("readJuryRandomnessProblems (SHI-348)", () => {
  it("finds nothing wrong in a wired community", async () => {
    expect(await read()).toEqual({ provider: [], network: [], roles: [] });
    expect(await read({}, { juryRandomness: undefined })).toEqual({ provider: [], network: [], roles: [] });
  });

  it.each([
    ["no provider", { provider: ZERO }, /no randomness provider/],
    ["another provider than the one of the run", { provider: STRANGER }, /uses .*0004.* not .*0003/],
    ["a provider of another community", { authority: STRANGER }, /another community/],
  ])("provider: reports %s", async (_name, chain, message) => {
    expect((await read(chain)).provider.join("; ")).toMatch(message);
  });

  it.each([
    ["another wrapper", { wrapper: STRANGER }, /wrapper .*0004/],
    ["other confirmations", { confirmations: 3 }, /3 confirmations.*100/],
    ["a wrapper without code", { code: "0x" }, /no contract code/],
  ])("network: reports %s", async (_name, chain, message) => {
    expect((await read(chain)).network.join("; ")).toMatch(message);
  });

  it("network: reports a chain without settings", async () => {
    expect((await read({}, { chainId: 1 })).network.join("; ")).toMatch(/no .*wrapper/i);
  });

  it.each([
    ["Engagements without role 23", { access: { [`24:${PROVIDER}`]: [5, 0] } }, /Engagements .*JURY_RANDOMNESS_CALLER_ROLE/],
    ["JuryRandomness without role 24", { access: { [`23:${ENGAGEMENTS}`]: [5, 0] } }, /JuryRandomness .*ENGAGEMENTS_JURY_ASSIGNER_ROLE/],
    ["Engagements without role 15", { access: { [`15:${ENGAGEMENTS}`]: [0, 0], [`23:${ENGAGEMENTS}`]: [5, 0], [`24:${PROVIDER}`]: [5, 0] } }, /Engagements .*VERIFIER_MANAGER_CALLER_ROLE/],
    ["a delayed grant", { access: { [`23:${ENGAGEMENTS}`]: [5, 60], [`24:${PROVIDER}`]: [5, 0] } }, /delay/],
    ["request open to another role", { selectorRoles: { [toFunctionSelector("assignJury(uint256,uint256)")]: 24n } }, /request is not bound/],
    ["assignJury open to another role", { selectorRoles: { [toFunctionSelector("request(uint256,uint256)")]: 23n } }, /assignJury is not bound/],
  ] as [string, Chain, RegExp][])("roles: reports %s", async (_name, chain, message) => {
    expect((await read(chain)).roles.join("; ")).toMatch(message);
  });

  it("roles: reports a stranger, also with a grant that is not active yet, from the history or the known accounts", async () => {
    const access = { [`23:${ENGAGEMENTS}`]: [5, 0], [`24:${PROVIDER}`]: [5, 0], [`24:${STRANGER}`]: [9e9, 0] } as Chain["access"];
    expect((await read({ access, history: [ENGAGEMENTS, PROVIDER, STRANGER] })).roles.join()).toMatch(/0004 holds ENGAGEMENTS_JURY_ASSIGNER_ROLE/);
    const limited = await read({ access, history: "it refused" });
    expect(limited.roles.join()).toMatch(/0004 holds ENGAGEMENTS_JURY_ASSIGNER_ROLE/);
    expect(limited.historyGap).toBe("it refused");
    // A replaced provider keeps role 24 to finish its requests: the reader is told to wait, and how to revoke it
    const old = limited.roles.join();
    expect(old).toContain(`cast send ${MANAGER} "revokeRole(uint64,address)" 24 ${STRANGER}`);
    expect(old).toMatch(/replaced provider.*none of its requests is pending/);
    const caller = (await read({ access: { ...access, [`24:${STRANGER}`]: [0, 0], [`23:${STRANGER}`]: [1, 0] } as never, history: [STRANGER] })).roles.join();
    expect(caller).toContain(`cast send ${MANAGER} "revokeRole(uint64,address)" 23 ${STRANGER}`);
    expect(caller).not.toMatch(/replaced provider/);
  });

  it("fails closed when the chain cannot be read", async () => {
    const down = client();
    down.readContract.mockRejectedValue(new Error("rpc down"));
    down.getBytecode.mockRejectedValue(new Error("rpc down"));
    const problems = await readJuryRandomnessProblems(down, {
      chainId: CHAIN, accessManager: MANAGER, engagements: ENGAGEMENTS, juryRandomness: PROVIDER, known: [], grants: { accounts: () => [] },
    });
    expect(problems.provider).not.toEqual([]);
    expect(problems.network).not.toEqual([]);
    expect(problems.roles).not.toEqual([]);
  });
});
