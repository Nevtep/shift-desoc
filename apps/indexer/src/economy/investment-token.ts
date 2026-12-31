import { parseAbi } from "viem";

const abi = parseAbi(["function investmentToken() view returns (address)"]);
const cache = new Map<string, string>();

/**
 * The ERC-20 investors pay with, read from the cohort manager (no event carries it). It is fixed per manager, so it is
 * cached; a failed read is NOT swallowed, Ponder retries the event instead of recording an inflow with the wrong asset.
 */
export const readInvestmentToken = async (context: any, manager: string): Promise<string> => {
  const key = `${context.network?.chainId ?? 0}:${manager.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const token = String(await context.client.readContract({ abi, address: manager, functionName: "investmentToken" })).toLowerCase();
  cache.set(key, token);
  return token;
};

/** Test seam: the cache is process-wide. */
export const clearInvestmentTokenCache = () => cache.clear();
