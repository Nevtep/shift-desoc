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

/** The events of a range, oldest first: in one request, or in chunks, few at once, when the node limits the range. */
export async function readLogsInChunks<T>(
  read: (fromBlock: bigint, toBlock: bigint) => Promise<T[]>,
  { fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint },
): Promise<T[]> {
  try {
    return await read(fromBlock, toBlock);
  } catch (error) {
    if (toBlock - fromBlock < LOG_CHUNK_BLOCKS) throw error;
  }
  const chunk = async (start: bigint): Promise<T[]> => {
    const end = start + LOG_CHUNK_BLOCKS - 1n;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await read(start, end > toBlock ? toBlock : end);
      } catch (error) {
        if (attempt === CHUNK_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 500));
      }
    }
  };
  const logs: T[] = [];
  for (let start = fromBlock; start <= toBlock; start += LOG_CHUNK_BLOCKS * BigInt(CHUNKS_AT_ONCE)) {
    const starts: bigint[] = [];
    for (let i = 0; i < CHUNKS_AT_ONCE; i += 1) {
      const next = start + BigInt(i) * LOG_CHUNK_BLOCKS;
      if (next <= toBlock) starts.push(next);
    }
    logs.push(...(await Promise.all(starts.map(chunk))).flat());
  }
  return logs;
}
