import { concatHex, encodeDeployData, getCreate2Address, isAddress, isAddressEqual, pad, parseUnits, zeroHash, type Abi, type Address, type Hex } from "viem";

import registryArtifact from "../../abis/ValuableActionRegistry.json" assert { type: "json" };
import sbtArtifact from "../../abis/ValuableActionSBT.json" assert { type: "json" };
import tokenArtifact from "../../abis/CommunityTokenAddon.json" assert { type: "json" };

export const COMMUNITY_TOKEN_ABI = tokenArtifact.abi as Abi;
const SBT_ABI = sbtArtifact.abi as Abi;
const REGISTRY_ABI = registryArtifact.abi as Abi;

export const COMMUNITY_TOKEN_DECIMALS = 18;
/** The amount is a `uint208` in the contract. */
export const MAX_AMOUNT = 2n ** 208n - 1n;

/**
 * The public CREATE2 deployer, with the same address on every network that has it. It takes a salt and a creation code. The
 * address of the new contract depends on both, so the right address proves which constructor ran.
 */
export const CREATE2_DEPLOYER: Address = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
/** Always the same: one community has one token for each name and symbol, so two cannot be confused. */
const SALT = zeroHash;

export type TokenReadClient = {
  getBytecode(args: { address: Address }): Promise<Hex | undefined>;
  readContract(args: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
};

/** The artifact the Manager deploys, loaded only when it is needed: it carries the whole code of the contract. */
const loadTokenBundle = async () => {
  const bundle = await import("../deploy/bundled-contracts/CommunityTokenAddon.json");
  return { bytecode: bundle.bytecode as Hex, deployedBytecode: bundle.deployedBytecode as Hex };
};

export async function hasCode(client: Pick<TokenReadClient, "getBytecode">, address: Address): Promise<boolean> {
  const code = await client.getBytecode({ address });
  return Boolean(code && code !== "0x");
}

/** Where the token of this community with this name and symbol is, and the data that creates it there. */
export async function tokenDeployment(sbt: Address, name: string, symbol: string): Promise<{ address: Address; data: Hex }> {
  const { bytecode } = await loadTokenBundle();
  const creationCode = encodeDeployData({ abi: COMMUNITY_TOKEN_ABI, bytecode, args: [sbt, name, symbol] });
  return { address: getCreate2Address({ from: CREATE2_DEPLOYER, salt: SALT, bytecode: creationCode }), data: concatHex([SALT, creationCode]) };
}

/** The SBT contract is the only immutable: the compiler leaves 32 zero bytes after a PUSH32 (7f) in its place. */
const isTokenCode = async (code: Hex | undefined, sbt: Address) => {
  const { deployedBytecode } = await loadTokenBundle();
  return code?.toLowerCase() === deployedBytecode.replaceAll(`7f${"0".repeat(64)}`, `7f${pad(sbt).slice(2)}`).toLowerCase();
};

const runsTokenCode = async (client: TokenReadClient, address: Address, sbt: Address) => isTokenCode(await client.getBytecode({ address }), sbt);

/** How long to wait for a contract that a node one block behind does not have yet. */
export type CodeWait = { tries: number; delayMs: number };

/** The code at `address`, read again while it is empty. Code that is there is returned at once, whatever it is. */
async function readCode(client: TokenReadClient, address: Address, wait: CodeWait): Promise<Hex | undefined> {
  for (let i = 1; ; i++) {
    const code = await client.getBytecode({ address });
    if ((code && code !== "0x") || i >= wait.tries) return code;
    await new Promise((resolve) => setTimeout(resolve, wait.delayMs));
  }
}

export type TokenInfo = { address: Address; name: string; symbol: string; supply: bigint };

async function readTokenInfo(client: TokenReadClient, address: Address): Promise<TokenInfo> {
  const read = (functionName: string) => client.readContract({ address, abi: COMMUNITY_TOKEN_ABI, functionName });
  const [name, symbol, supply] = await Promise.all([read("name"), read("symbol"), read("totalSupply")]);
  return { address, name: name as string, symbol: symbol as string, supply: supply as bigint };
}

const isOriginal = async (sbt: Address, token: TokenInfo) => isAddressEqual((await tokenDeployment(sbt, token.name, token.symbol)).address, token.address);

/** The add-ons of the SBT contract that are tokens made by the Manager. A failed read throws: it is not the same as "none". */
export async function findCommunityTokens(client: TokenReadClient, sbt: Address): Promise<Address[]> {
  const addons = (await client.readContract({ address: sbt, abi: SBT_ABI, functionName: "addons" })) as readonly Address[];
  const found = await Promise.all(
    // Only a contract with the code of the token is asked for its name: another one may not answer
    addons.map(async (address) => (await runsTokenCode(client, address, sbt)) && isOriginal(sbt, await readTokenInfo(client, address)))
  );
  return addons.filter((_, i) => found[i]);
}

export type TokenProblem = "missing" | "code" | "origin" | "authority" | "name";
export type TokenCheck = { problems: TokenProblem[]; token: TokenInfo | null };

/**
 * What must be true before a token is installed. The code alone is not enough: another constructor can leave the same code
 * with a hidden balance. A failed read throws, so it never counts as a passed check. An address without code is read again
 * as `wait` says, because a token created a moment ago may not be on the node yet.
 */
export async function checkCommunityToken(
  client: TokenReadClient,
  address: Address,
  community: { sbt: Address; accessManager: Address },
  wait: CodeWait = { tries: 1, delayMs: 0 }
): Promise<TokenCheck> {
  const code = await readCode(client, address, wait);
  if (!code || code === "0x") return { problems: ["missing"], token: null };
  // With other code, its answers prove nothing
  if (!(await isTokenCode(code, community.sbt))) return { problems: ["code"], token: null };
  const [authority, token] = await Promise.all([
    client.readContract({ address, abi: COMMUNITY_TOKEN_ABI, functionName: "authority" }),
    readTokenInfo(client, address),
  ]);
  const problems: TokenProblem[] = [];
  if (!(await isOriginal(community.sbt, token))) problems.push("origin");
  if (!isAddressEqual(authority as Address, community.accessManager)) problems.push("authority");
  if (!token.name.trim() || !token.symbol.trim()) problems.push("name");
  return { problems, token };
}

export type TokenAction = { id: number; title: string; active: boolean; paysTokens: boolean; amount: bigint };
export type TokenState = TokenInfo & { balance: bigint | null; actions: TokenAction[] };

/** `Types.ActionCategory`: an engagement of any other category issues a WORK SBT (`Engagements._mapCategoryToSubtype`). */
const CREDENTIAL_CATEGORY = 3;

/** The token, the balance of `account` and what every action of the community pays. A failed read throws. */
export async function readTokenState(client: TokenReadClient, address: Address, registry: Address, account: Address | undefined): Promise<TokenState> {
  const token = (functionName: string, args: readonly unknown[]) => client.readContract({ address, abi: COMMUNITY_TOKEN_ABI, functionName, args }) as Promise<bigint>;
  const fromRegistry = (functionName: string, args: readonly unknown[] = []) => client.readContract({ address: registry, abi: REGISTRY_ABI, functionName, args });
  const [info, balance, lastId] = await Promise.all([readTokenInfo(client, address), account ? token("balanceOf", [account]) : null, fromRegistry("lastId")]);
  const actions = await Promise.all(
    Array.from({ length: Number(lastId) }, async (_, i): Promise<TokenAction> => {
      const id = [BigInt(i + 1)];
      const [action, active, amount] = await Promise.all([fromRegistry("getValuableAction", id), fromRegistry("isValuableActionActive", id), token("amountOf", id)]);
      const { category, titleTemplate } = action as { category: number; titleTemplate: string };
      return { id: i + 1, title: titleTemplate.trim(), active: active as boolean, paysTokens: Number(category) !== CREDENTIAL_CATEGORY, amount };
    })
  );
  return { ...info, balance, actions };
}

/** An amount typed by a person in units of the contract; null when it is not valid. Zero is valid: it stops the issue. */
export function parseAmount(input: string): bigint | null {
  const value = input.trim();
  if (!/^\d+(\.\d{1,18})?$/.test(value)) return null;
  const amount = parseUnits(value, COMMUNITY_TOKEN_DECIMALS);
  return amount <= MAX_AMOUNT ? amount : null;
}

const deployedKey = (chainId: number, communityId: number) => `community-token:${chainId}:${communityId}`;

/** The last token deployed from this browser, so a reload or the days of a vote do not lose its address. */
export function rememberDeployedToken(chainId: number, communityId: number, address: Address): void {
  try {
    window.localStorage.setItem(deployedKey(chainId, communityId), address);
  } catch {
    // The address is also on screen
  }
}

export function recallDeployedToken(chainId: number, communityId: number): Address | null {
  try {
    const value = window.localStorage.getItem(deployedKey(chainId, communityId));
    return value && isAddress(value) ? value : null;
  } catch {
    return null;
  }
}
