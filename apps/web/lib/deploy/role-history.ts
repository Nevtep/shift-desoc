import type { Abi, Address, PublicClient } from "viem";

/** Public RPCs often limit the range of a log query; a run that just deployed still fits in the last blocks. */
const RECENT_BLOCKS = 9_000n;

/** Every account in the RoleGranted events that match, or the recent ones when the RPC refuses the whole range. */
export async function accountsEverGranted(
  client: PublicClient,
  contract: { address: Address; abi: Abi; args: Record<string, unknown> },
): Promise<{ accounts: string[]; full: boolean }> {
  const granted = async (fromBlock: bigint) => {
    const logs = await client.getContractEvents({ ...contract, eventName: "RoleGranted", fromBlock, toBlock: "latest" });
    return logs.map((log) => String((log as unknown as { args: { account: string } }).args.account));
  };
  try {
    return { accounts: await granted(0n), full: true };
  } catch {
    try {
      const latest = await client.getBlockNumber();
      return { accounts: await granted(latest > RECENT_BLOCKS ? latest - RECENT_BLOCKS : 0n), full: false };
    } catch {
      return { accounts: [], full: false };
    }
  }
}
