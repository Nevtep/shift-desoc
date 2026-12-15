import { erc20Abi, getAddress, isAddress, zeroAddress, type Address } from "viem";

import type { TreasuryBalance } from "../economy/treasury";
import { createTokenMetaReader, readBackingToken } from "./token-meta";

type ReadClient = {
  readContract(args: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
};

/**
 * `balanceOf(safe)` on chain for the tokens the page knows about, plus the community token and its backing token.
 * A failed read is `balance: null` (unknown), never zero. ERC-20 has no on-chain enumeration of holdings.
 */
export async function readSafeBalances(
  client: ReadClient,
  input: { safe: Address; communityToken: string | null | undefined; tokens: string[] }
): Promise<TreasuryBalance[]> {
  const community = input.communityToken && isAddress(input.communityToken, { strict: false }) ? (input.communityToken as Address) : null;
  const backing = community ? await readBackingToken(client, community) : null;
  const unique = new Map<string, Address>();
  for (const token of [...input.tokens, community, backing]) {
    if (!token || !isAddress(token, { strict: false }) || token === zeroAddress) continue;
    const key = token.toLowerCase();
    if (!unique.has(key)) unique.set(key, token as Address);
  }
  const meta = createTokenMetaReader(client);
  return Promise.all(
    [...unique.values()].map(async (token) => {
      const [info, balance] = await Promise.all([
        meta(token),
        client
          .readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [getAddress(input.safe)] })
          .then((value) => value as bigint, () => null),
      ]);
      return { token, symbol: info?.symbol ?? null, decimals: info?.decimals ?? null, balance };
    })
  );
}
