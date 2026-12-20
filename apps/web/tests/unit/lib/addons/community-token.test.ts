import { concatHex, encodeAbiParameters, getAddress, keccak256, pad, type Address } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import bundle from "../../../../lib/deploy/bundled-contracts/CommunityTokenAddon.json";
import {
  checkCommunityToken,
  CREATE2_DEPLOYER,
  findCommunityTokens,
  MAX_AMOUNT,
  parseAmount,
  readTokenState,
  recallDeployedToken,
  rememberDeployedToken,
  tokenDeployment,
  type TokenReadClient,
} from "../../../../lib/addons/community-token";

const SBT: Address = "0x00000000000000000000000000000000000000b7";
const OTHER_SBT: Address = "0x00000000000000000000000000000000000000b8";
const AM: Address = "0x00000000000000000000000000000000000000a2";
const FORGED: Address = "0x00000000000000000000000000000000000000c1";
const OTHER: Address = "0x00000000000000000000000000000000000000c2";

const ZEROS = "0".repeat(64);
/** What the chain returns: the compiled code with the SBT in the place of the immutable. */
const codeFor = (sbt: Address) => bundle.deployedBytecode.replaceAll(`7f${ZEROS}`, `7f${pad(sbt).slice(2).toLowerCase()}`) as `0x${string}`;

/** Where the CREATE2 deployer puts the token, calculated by hand: keccak256(ff, deployer, salt, keccak256(creation code)). */
function addressOf(sbt: Address, name: string, symbol: string): Address {
  const creation = concatHex([
    bundle.bytecode as `0x${string}`,
    encodeAbiParameters([{ type: "address" }, { type: "string" }, { type: "string" }], [sbt, name, symbol]),
  ]);
  const hash = keccak256(concatHex(["0xff", "0x4e59b44847b379578588920cA78FbF26c0B4956C", `0x${ZEROS}`, keccak256(creation)]));
  return getAddress(`0x${hash.slice(-40)}`);
}
const ORIGINAL = addressOf(SBT, "Harvest", "HRV");

type Answers = Record<string, unknown>;
/** A chain with these contracts; a contract that is not the one asked has no answer. */
function client(contracts: Record<Address, { code?: string; answers: Answers }>): TokenReadClient {
  const at = (address: Address) => contracts[address];
  return {
    getBytecode: vi.fn(async ({ address }) => at(address)?.code as `0x${string}` | undefined),
    readContract: vi.fn(async ({ address, functionName, args }) => {
      const value = at(address)?.answers[functionName];
      if (value === undefined) throw new Error(`unexpected ${functionName}`);
      if (value instanceof Error) throw value;
      return typeof value === "function" ? value(...(args ?? [])) : value;
    }),
  };
}

const GOOD = { authority: AM.toUpperCase().replace("0X", "0x"), name: "Harvest", symbol: "HRV", totalSupply: 5n };
const token = (answers: Answers = GOOD, code: string = codeFor(SBT)) => ({ code, answers });

describe("where a token is created (SHI-330)", () => {
  it("depends on the community, the name and the symbol, and the data is the salt and the creation code", async () => {
    const { address, data } = await tokenDeployment(SBT, "Harvest", "HRV");
    expect(address).toBe(ORIGINAL);
    expect(CREATE2_DEPLOYER).toBe("0x4e59b44847b379578588920cA78FbF26c0B4956C");
    expect(data.slice(0, 66)).toBe(`0x${ZEROS}`);
    expect(data.slice(66).startsWith(bundle.bytecode.slice(2))).toBe(true);
    const others = [addressOf(OTHER_SBT, "Harvest", "HRV"), addressOf(SBT, "Harvest2", "HRV"), addressOf(SBT, "Harvest", "HRW")];
    expect(await Promise.all([tokenDeployment(OTHER_SBT, "Harvest", "HRV"), tokenDeployment(SBT, "Harvest2", "HRV"), tokenDeployment(SBT, "Harvest", "HRW")]).then((all) => all.map((d) => d.address))).toEqual(others);
  });

  // The address of a token depends on every byte of this code, its metadata included. If this fails, the contract or the
  // compiler changed and the Manager would stop recognising the tokens already created: keep the old code and check both.
  it("keeps the creation code of the tokens already created", () => {
    expect(keccak256(bundle.bytecode as `0x${string}`)).toBe("0x44c959de83ca31f1b9feb571921f54dd40cfd5a7b7a6107409329c7d89a6af4a");
  });
});

describe("findCommunityTokens", () => {
  it("returns only the add-ons that are original community tokens", async () => {
    const c = client({
      [SBT]: { answers: { addons: [OTHER, FORGED, ORIGINAL] } },
      [OTHER]: { code: "0x6000", answers: {} },
      [FORGED]: token(),
      [ORIGINAL]: token(),
    });
    expect(await findCommunityTokens(c, SBT)).toEqual([ORIGINAL]);
  });

  it("is empty without add-ons and throws when the chain does not answer", async () => {
    expect(await findCommunityTokens(client({ [SBT]: { answers: { addons: [] } } }), SBT)).toEqual([]);
    await expect(findCommunityTokens(client({ [SBT]: { answers: { addons: new Error("node down") } } }), SBT)).rejects.toThrow("node down");
    const halfway = client({ [SBT]: { answers: { addons: [ORIGINAL] } }, [ORIGINAL]: token({ ...GOOD, name: new Error("node down") }) });
    await expect(findCommunityTokens(halfway, SBT)).rejects.toThrow("node down");
  });
});

describe("checkCommunityToken", () => {
  const community = { sbt: SBT, accessManager: AM };
  const check = (contract: ReturnType<typeof token>, address = ORIGINAL) => checkCommunityToken(client({ [address]: contract }), address, community);

  it("passes the token created for this community and returns what to show", async () => {
    expect(await check(token())).toEqual({ problems: [], token: { address: ORIGINAL, name: "Harvest", symbol: "HRV", supply: 5n } });
  });

  it("refuses the same code at another address: its constructor could have left a hidden balance", async () => {
    expect((await check(token({ ...GOOD, totalSupply: 0n }), FORGED)).problems).toEqual(["origin"]);
  });

  it("refuses an address calculated for another name than the one it answers", async () => {
    expect((await check(token({ ...GOOD, name: "Harvest2" }))).problems).toEqual(["origin"]);
  });

  it.each([
    ["the token of another community", codeFor(OTHER_SBT)],
    ["a token without an SBT", bundle.deployedBytecode],
    ["one changed byte", codeFor(SBT).replace(/^0x60../, "0x60ff")],
    ["code added at the end", `${codeFor(SBT)}00`],
    ["a metadata block in the middle", codeFor(SBT).slice(0, 8002) + codeFor(SBT).slice(-106) + codeFor(SBT).slice(8002)],
  ])("refuses %s without asking it anything", async (_name, code) => {
    const c = client({ [ORIGINAL]: token(GOOD, code) });
    expect(await checkCommunityToken(c, ORIGINAL, community)).toEqual({ problems: ["code"], token: null });
    expect(c.readContract).not.toHaveBeenCalled();
  });

  it("waits for a contract that is not on the node yet, and then checks it", async () => {
    const c = client({ [ORIGINAL]: token() });
    const codes = ["0x", undefined, codeFor(SBT)];
    c.getBytecode = vi.fn(async () => codes.shift() as `0x${string}` | undefined);
    expect(await checkCommunityToken(c, ORIGINAL, community, { tries: 3, delayMs: 0 })).toMatchObject({ problems: [] });
    expect(c.getBytecode).toHaveBeenCalledTimes(3);
  });

  it("says that there is no contract after the last try, without asking it anything", async () => {
    const c = client({ [ORIGINAL]: token(GOOD, "0x") });
    expect(await checkCommunityToken(c, ORIGINAL, community, { tries: 3, delayMs: 0 })).toEqual({ problems: ["missing"], token: null });
    expect(c.getBytecode).toHaveBeenCalledTimes(3);
    expect(c.readContract).not.toHaveBeenCalled();
  });

  it("does not wait when the code is there but different", async () => {
    const c = client({ [ORIGINAL]: token(GOOD, codeFor(OTHER_SBT)) });
    expect((await checkCommunityToken(c, ORIGINAL, community, { tries: 3, delayMs: 0 })).problems).toEqual(["code"]);
    expect(c.getBytecode).toHaveBeenCalledTimes(1);
  });

  it("reports another authority and an empty name or symbol", async () => {
    expect((await check(token({ ...GOOD, authority: OTHER }))).problems).toEqual(["authority"]);
    expect((await check(token({ ...GOOD, name: " " }), addressOf(SBT, " ", "HRV"))).problems).toEqual(["name"]);
    expect((await check(token({ ...GOOD, symbol: "" }), addressOf(SBT, "Harvest", ""))).problems).toEqual(["name"]);
  });

  it("throws when a read fails, so it is never a passed check", async () => {
    await expect(check(token({ ...GOOD, authority: new Error("node down") }))).rejects.toThrow("node down");
  });
});

describe("readTokenState", () => {
  const REGISTRY: Address = "0x00000000000000000000000000000000000000e1";
  const contracts = {
    [ORIGINAL]: token({ ...GOOD, balanceOf: 4n, amountOf: (id: bigint) => (id === 1n ? 25n : 0n) }),
    [REGISTRY]: {
      answers: {
        lastId: 5n,
        getValuableAction: (id: bigint) => ({ category: [0, 1, 2, 3, 0][Number(id) - 1], titleTemplate: ` Action ${id} ` }),
        isValuableActionActive: (id: bigint) => id !== 5n,
      },
    },
  };

  it("reads every action of the community, and only a credential pays no tokens", async () => {
    const state = await readTokenState(client(contracts), ORIGINAL, REGISTRY, OTHER);
    expect(state).toMatchObject({ name: "Harvest", symbol: "HRV", supply: 5n, balance: 4n });
    expect(state.actions.map((a) => a.paysTokens)).toEqual([true, true, true, false, true]);
    expect(state.actions[0]).toEqual({ id: 1, title: "Action 1", active: true, paysTokens: true, amount: 25n });
    expect(state.actions[4]).toMatchObject({ active: false, amount: 0n });
  });

  it("does not invent a balance without a wallet", async () => {
    const c = client(contracts);
    expect((await readTokenState(c, ORIGINAL, REGISTRY, undefined)).balance).toBeNull();
    expect(c.readContract).not.toHaveBeenCalledWith(expect.objectContaining({ functionName: "balanceOf" }));
  });
});

describe("parseAmount", () => {
  it.each([
    ["25", 25n * 10n ** 18n],
    [" 0.5 ", 5n * 10n ** 17n],
    ["0", 0n],
    ["0.000000000000000001", 1n],
    ["1000000000000000000000000", 10n ** 42n],
  ])("reads %s", (input, expected) => expect(parseAmount(input)).toBe(expected));

  it.each(["", "-1", "1,5", "1e3", "abc", "0.0000000000000000001"])("refuses %j", (input) => expect(parseAmount(input)).toBeNull());

  it("refuses more than the contract can hold", () => {
    expect(MAX_AMOUNT).toBe(411376139330301510538742295639337626245683966408394965837152255n);
    expect(parseAmount("411376139330301510538742295639337626245683966.408394965837152255")).toBe(MAX_AMOUNT);
    expect(parseAmount("411376139330301510538742295639337626245683966.408394965837152256")).toBeNull();
  });
});

describe("the last deployed token", () => {
  beforeEach(() => window.localStorage.clear());

  it("is remembered per network and community, and only if it is an address", () => {
    expect(recallDeployedToken(84532, 1)).toBeNull();
    rememberDeployedToken(84532, 1, ORIGINAL);
    expect(recallDeployedToken(84532, 1)).toBe(ORIGINAL);
    expect(recallDeployedToken(84532, 2)).toBeNull();
    expect(recallDeployedToken(8453, 1)).toBeNull();
    window.localStorage.setItem("community-token:84532:1", "<script>");
    expect(recallDeployedToken(84532, 1)).toBeNull();
  });
});
