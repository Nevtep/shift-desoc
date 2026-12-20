import type { PublicClient } from "viem";

import { Gap, readParts } from "./role-history";
import { steadyClient, steadyRead } from "./steady-client";

/** What the Manager needs from a node for every window it reads. */
export const LOG_CHUNK_BLOCKS = 10_000n;
/** Longer than this, a page that searches in the background gives up and asks for another node. */
const MAX_MINUTES = 1;

/**
 * The blocks of the last `seconds` (SHI-349). The time between blocks depends on the network, and it changes (Base went
 * from 2 s to 0.2 s), so it is measured on the chain. The range may start earlier, never later.
 */
export async function recentBlocks(client: Pick<PublicClient, "getBlock">, seconds: number): Promise<{ fromBlock: bigint; toBlock: bigint }> {
  const latest = await client.getBlock();
  const wanted = BigInt(seconds);
  let distance = LOG_CHUNK_BLOCKS;
  while (distance < latest.number) {
    const older = await client.getBlock({ blockNumber: latest.number - distance });
    const elapsed = latest.timestamp - older.timestamp;
    if (elapsed >= wanted) return { fromBlock: older.number, toBlock: latest.number };
    // 10% more than the estimate, so that the next block is usually old enough
    distance = elapsed > 0n ? (distance * wanted * 11n) / (elapsed * 10n) + 1n : distance * 10n;
  }
  return { fromBlock: 0n, toBlock: latest.number };
}

/**
 * The events of a range, oldest first, in parts of the size that the node serves. With an `error`, some of them are
 * missing: the newest parts are read first.
 */
export async function readRecentLogs<T extends { blockNumber: bigint | null; logIndex: number | null }>(
  source: PublicClient,
  read: (fromBlock: bigint, toBlock: bigint) => Promise<T[]>,
  { fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint },
): Promise<{ logs: T[]; error?: Gap }> {
  const client = steadyClient(source);
  const logs: T[] = [];
  let error: Gap | undefined;
  try {
    await readParts(
      { pending: [[fromBlock, toBlock]], total: toBlock - fromBlock + 1n },
      async ([from, to], repeats) => void logs.push(...(await steadyRead(client, () => read(from, to), repeats))),
      { maxMinutes: MAX_MINUTES },
    );
  } catch (cause) {
    if (!(cause instanceof Gap)) throw cause;
    error = cause;
  }
  logs.sort((a, b) => Number((a.blockNumber ?? 0n) - (b.blockNumber ?? 0n)) || (a.logIndex ?? 0) - (b.logIndex ?? 0));
  return { logs, ...(error ? { error } : {}) };
}
