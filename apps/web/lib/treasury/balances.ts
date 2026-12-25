import { erc20Abi, getAddress, isAddress, zeroAddress, type Address } from "viem";

import type { TreasuryBalance } from "../economy/treasury";
import { createTokenMetaReader, readStoreToken } from "./token-meta";

type ReadClient = {
  readContract(args: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
};

/**
 * `balanceOf(safe)` on chain for the tokens the page knows about, plus the store's payment token (read from the Marketplace).
 * A failed read is `balance: null` (unknown), never zero. ERC-20 has no on-chain enumeration of holdings.
 */
export async function readSafeBalances(
  client: ReadClient,
  input: { safe: Address; marketplace: string | null | undefined; tokens: string[] }
): Promise<TreasuryBalance[]> {
  const store = input.marketplace && isAddress(input.marketplace, { strict: false }) ? (input.marketplace as Address) : null;
  const backing = store ? await readStoreToken(client, store) : null;
  const unique = new Map<string, Address>();
  for (const token of [...input.tokens, backing]) {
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
