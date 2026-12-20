import { pad, type Address } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import bundle from "../../../../lib/deploy/bundled-contracts/CommunityTokenAddon.json";
import {
  checkCommunityToken,
  findCommunityTokens,
  isCommunityTokenCode,
  MAX_AMOUNT,
  parseAmount,
  recallDeployedToken,
  rememberDeployedToken,
  type TokenReadClient,
} from "../../../../lib/addons/community-token";

const SBT: Address = "0x00000000000000000000000000000000000000B7";
const OTHER_SBT: Address = "0x00000000000000000000000000000000000000b8";
const AM: Address = "0x00000000000000000000000000000000000000a2";
const TOKEN: Address = "0x00000000000000000000000000000000000000c1";
const OTHER: Address = "0x00000000000000000000000000000000000000c2";

const ZEROS = "0".repeat(64);
/** What the chain returns: the compiled code with the SBT in the place of the immutable. */
const codeFor = (sbt: Address) => bundle.deployedBytecode.replaceAll(`7f${ZEROS}`, `7f${pad(sbt).slice(2).toLowerCase()}`) as `0x${string}`;

function client(answers: Record<string, unknown>, codes: Record<string, `0x${string}` | undefined>): TokenReadClient {
  return {
    getBytecode: vi.fn(async ({ address }) => codes[address]),
    readContract: vi.fn(async ({ functionName }) => {
      const value = answers[functionName];
      if (value instanceof Error) throw value;
      return value;
    }),
  };
}

const GOOD = { authority: AM.toUpperCase().replace("0X", "0x"), name: "Harvest", symbol: "HRV", totalSupply: 5n };

describe("code of the community token (SHI-330)", () => {
  it("has the address of the SBT as its immutable in the bundle", () => {
    expect(bundle.deployedBytecode).toContain(`7f${ZEROS}`);
  });

  it("accepts the compiled code made for this SBT, whatever its metadata", () => {
    const code = codeFor(SBT);
    expect(isCommunityTokenCode(code, bundle.deployedBytecode, SBT)).toBe(true);
    const otherComments = code.replace(/a2646970667358221220[0-9a-f]{64}/, `a2646970667358221220${"9".repeat(64)}`);
    expect(otherComments).not.toBe(code);
    expect(isCommunityTokenCode(otherComments, bundle.deployedBytecode, SBT)).toBe(true);
  });

  it.each([
    ["no code", undefined],
    ["empty code", "0x"],
    ["the token of another community", codeFor(OTHER_SBT)],
    ["a token without an SBT", bundle.deployedBytecode],
    ["one changed byte", codeFor(SBT).replace(/^0x60../, "0x60ff")],
    ["code added at the end", `${codeFor(SBT)}00`],
  ])("refuses %s", (_name, code) => {
    expect(isCommunityTokenCode(code, bundle.deployedBytecode, SBT)).toBe(false);
  });
});

describe("findCommunityTokens", () => {
  it("returns only the add-ons that are community tokens", async () => {
    const c = client({ addons: [OTHER, TOKEN] }, { [OTHER]: "0x6000", [TOKEN]: codeFor(SBT) });
    expect(await findCommunityTokens(c, SBT)).toEqual([TOKEN]);
  });

  it("is empty without add-ons and throws when the chain does not answer", async () => {
    expect(await findCommunityTokens(client({ addons: [] }, {}), SBT)).toEqual([]);
    await expect(findCommunityTokens(client({ addons: new Error("node down") }, {}), SBT)).rejects.toThrow("node down");
  });
});

describe("checkCommunityToken", () => {
  const community = { sbt: SBT, accessManager: AM };
  const codes = { [TOKEN]: codeFor(SBT) };

  it("passes the token deployed for this community and returns what to show", async () => {
    expect(await checkCommunityToken(client(GOOD, codes), TOKEN, community)).toEqual({
      problems: [],
      token: { address: TOKEN, name: "Harvest", symbol: "HRV", supply: 5n },
    });
  });

  it("does not ask anything to a contract with other code", async () => {
    const c = client(GOOD, { [TOKEN]: "0x6000" });
    expect(await checkCommunityToken(c, TOKEN, community)).toEqual({ problems: ["code"], token: null });
    expect(c.readContract).not.toHaveBeenCalled();
  });

  it("reports another authority and an empty name or symbol", async () => {
    expect((await checkCommunityToken(client({ ...GOOD, authority: OTHER }, codes), TOKEN, community)).problems).toEqual(["authority"]);
    expect((await checkCommunityToken(client({ ...GOOD, name: " " }, codes), TOKEN, community)).problems).toEqual(["name"]);
    expect((await checkCommunityToken(client({ ...GOOD, symbol: "" }, codes), TOKEN, community)).problems).toEqual(["name"]);
  });

  it("throws when a read fails, so it is never a passed check", async () => {
    await expect(checkCommunityToken(client({ ...GOOD, authority: new Error("node down") }, codes), TOKEN, community)).rejects.toThrow("node down");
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
    rememberDeployedToken(84532, 1, TOKEN);
    expect(recallDeployedToken(84532, 1)).toBe(TOKEN);
    expect(recallDeployedToken(84532, 2)).toBeNull();
    expect(recallDeployedToken(8453, 1)).toBeNull();
    window.localStorage.setItem("community-token:84532:1", "<script>");
    expect(recallDeployedToken(84532, 1)).toBeNull();
  });
});
