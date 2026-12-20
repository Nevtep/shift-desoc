import { isAddress, pad, parseUnits, type Abi, type Address } from "viem";

import sbtArtifact from "../../abis/ValuableActionSBT.json" assert { type: "json" };
import tokenArtifact from "../../abis/CommunityTokenAddon.json" assert { type: "json" };
import { withoutMetadata } from "../deploy/preflight";

export const COMMUNITY_TOKEN_ABI = tokenArtifact.abi as Abi;
const SBT_ABI = sbtArtifact.abi as Abi;

export const COMMUNITY_TOKEN_DECIMALS = 18;
/** The amount is a `uint208` in the contract. */
export const MAX_AMOUNT = 2n ** 208n - 1n;

export type TokenReadClient = {
  getBytecode(args: { address: Address }): Promise<`0x${string}` | undefined>;
  readContract(args: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
};

/** The artifact the Manager deploys, loaded only when it is needed: it carries the whole code of the contract. */
export const loadTokenBundle = async () => {
  const bundle = await import("../deploy/bundled-contracts/CommunityTokenAddon.json");
  return { abi: bundle.abi as Abi, bytecode: bundle.bytecode as `0x${string}`, deployedBytecode: bundle.deployedBytecode as `0x${string}` };
};

/**
 * Whether `code` is the bundled token made for this SBT contract. The address of the SBT is the only immutable: the compiler
 * leaves 32 zero bytes after a PUSH32 (7f) in its place. The metadata is left out, as in the check of the factories.
 */
export function isCommunityTokenCode(code: string | undefined, bundled: string, sbt: Address): boolean {
  if (!code || code === "0x") return false;
  const expected = withoutMetadata(bundled).replaceAll(`7f${"0".repeat(64)}`, `7f${pad(sbt).slice(2).toLowerCase()}`);
  return withoutMetadata(code) === expected;
}

/** The add-ons of the SBT contract that are community tokens. A failed read throws: it is not the same as "none". */
export async function findCommunityTokens(client: TokenReadClient, sbt: Address): Promise<Address[]> {
  const addons = (await client.readContract({ address: sbt, abi: SBT_ABI, functionName: "addons" })) as readonly Address[];
  if (addons.length === 0) return [];
  const { deployedBytecode } = await loadTokenBundle();
  const codes = await Promise.all(addons.map((address) => client.getBytecode({ address })));
  return addons.filter((_, i) => isCommunityTokenCode(codes[i], deployedBytecode, sbt));
}

export type TokenInfo = { address: Address; name: string; symbol: string; supply: bigint };

export async function readTokenInfo(client: TokenReadClient, address: Address): Promise<TokenInfo> {
  const [name, symbol, supply] = await Promise.all([
    client.readContract({ address, abi: COMMUNITY_TOKEN_ABI, functionName: "name" }),
    client.readContract({ address, abi: COMMUNITY_TOKEN_ABI, functionName: "symbol" }),
    client.readContract({ address, abi: COMMUNITY_TOKEN_ABI, functionName: "totalSupply" }),
  ]);
  return { address, name: name as string, symbol: symbol as string, supply: supply as bigint };
}

export type TokenProblem = "code" | "authority" | "name";
export type TokenCheck = { problems: TokenProblem[]; token: TokenInfo | null };

/** What must be true before a token is installed. A failed read throws, so it never counts as a passed check. */
export async function checkCommunityToken(
  client: TokenReadClient,
  address: Address,
  community: { sbt: Address; accessManager: Address }
): Promise<TokenCheck> {
  const { deployedBytecode } = await loadTokenBundle();
  // With other code, its answers prove nothing
  if (!isCommunityTokenCode(await client.getBytecode({ address }), deployedBytecode, community.sbt)) return { problems: ["code"], token: null };
  const [authority, token] = await Promise.all([
    client.readContract({ address, abi: COMMUNITY_TOKEN_ABI, functionName: "authority" }),
    readTokenInfo(client, address),
  ]);
  const problems: TokenProblem[] = [];
  if (String(authority).toLowerCase() !== community.accessManager.toLowerCase()) problems.push("authority");
  if (!token.name.trim() || !token.symbol.trim()) problems.push("name");
  return { problems, token };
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
