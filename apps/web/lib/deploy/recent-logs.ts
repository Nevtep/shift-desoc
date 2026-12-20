import type { PublicClient } from "viem";

/** Many nodes serve at most this many blocks of events per request. */
export const LOG_CHUNK_BLOCKS = 10_000n;
const CHUNKS_AT_ONCE = 10;
const CHUNK_ATTEMPTS = 3;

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
 * The events of a range, oldest first: in one request, or in chunks, few at once, when the node limits the range.
 * The newest chunks are read first. With an `error`, the ones before the first chunk that failed are missing.
 */
export async function readLogsInChunks<T>(
  read: (fromBlock: bigint, toBlock: bigint) => Promise<T[]>,
  { fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint },
): Promise<{ logs: T[]; error?: unknown }> {
  try {
    return { logs: await read(fromBlock, toBlock) };
  } catch (error) {
    if (toBlock - fromBlock < LOG_CHUNK_BLOCKS) return { logs: [], error };
  }
  const chunk = async (end: bigint): Promise<T[]> => {
    const start = end - LOG_CHUNK_BLOCKS + 1n;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await read(start > fromBlock ? start : fromBlock, end);
      } catch (error) {
        if (attempt === CHUNK_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 500));
      }
    }
  };
  const newestFirst: T[][] = [];
  const oldestFirst = () => newestFirst.reverse().flat();
  for (let end = toBlock; end >= fromBlock; end -= LOG_CHUNK_BLOCKS * BigInt(CHUNKS_AT_ONCE)) {
    const ends = Array.from({ length: CHUNKS_AT_ONCE }, (_, i) => end - BigInt(i) * LOG_CHUNK_BLOCKS).filter((block) => block >= fromBlock);
    for (const result of await Promise.allSettled(ends.map(chunk))) {
      if (result.status === "rejected") return { logs: oldestFirst(), error: result.reason };
      newestFirst.push(result.value);
    }
  }
  return { logs: oldestFirst() };
}
