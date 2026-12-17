import type { Address } from "viem";

import { erc20Abi } from "viem";

import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };

const TOKEN_ABI = erc20Abi as readonly unknown[];
const STORE_ABI = marketplaceArtifact.abi as readonly unknown[];

type ReadClient = {
  readContract(args: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
};

export type TokenMeta = { decimals: number; symbol: string | null };

/**
 * ERC-20 `decimals()` / `symbol()` reads (any ERC-20 answers them). Cached per token;
 * a failed `decimals()` read is `null` (unknown, raw base units are shown), a failed `symbol()` only drops the symbol.
 */
export function createTokenMetaReader(client: ReadClient): (token: Address) => Promise<TokenMeta | null> {
  const cache = new Map<string, Promise<TokenMeta | null>>();
  return (token) => {
    const key = token.toLowerCase();
    const hit = cache.get(key);
    if (hit) return hit;
    const read = (async () => {
      try {
        const decimals = Number(await client.readContract({ address: token, abi: TOKEN_ABI, functionName: "decimals" }));
        if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) return null;
        const symbol = await client.readContract({ address: token, abi: TOKEN_ABI, functionName: "symbol" }).then((v) => (typeof v === "string" && v ? v : null), () => null);
        return { decimals, symbol };
      } catch {
        return null;
      }
    })();
    cache.set(key, read);
    return read;
  };
}

/** `Marketplace.usdc()`: the stablecoin the store sells in and the off-ramp pays out; `null` when it cannot be read. */
export async function readStoreToken(client: ReadClient, marketplace: Address): Promise<Address | null> {
  try {
    const v = await client.readContract({ address: marketplace, abi: STORE_ABI, functionName: "usdc" });
    return typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) && !/^0x0{40}$/.test(v) ? (v as Address) : null;
  } catch {
    return null;
  }
}
