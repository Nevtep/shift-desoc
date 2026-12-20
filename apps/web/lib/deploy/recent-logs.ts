import type { PublicClient } from "viem";

/** Blocks of events per request, from the limit of most nodes to the one of the public node of Base Sepolia. */
const CHUNK_SIZES = [10_000n, 2_000n, 1_000n, 500n, 200n];
/** What the Manager needs from a node for every window it reads. */
export const LOG_CHUNK_BLOCKS = CHUNK_SIZES[0];
/** Enough for 12 days of blocks of 0.2 s with the largest chunk. More would take minutes and end in a rate limit. */
const MAX_REQUESTS = 600n;
const CHUNKS_AT_ONCE = 10;
const CHUNK_ATTEMPTS = 3;

/** The node did not serve the events. The message has its reason only, without the dump of the request. */
export class ChainEventsError extends Error {
  constructor(cause: unknown) {
    const { details, message } = cause as { details?: string; message?: string };
    const text = details || message?.split("\n")[0] || String(cause);
    // Some nodes answer with an HTTP error whose body is the JSON-RPC one
    super(/"message":"([^"]+)"/.exec(text)?.[1] ?? text, { cause });
  }
}

/** A refusal that a smaller range solves. Each provider words it in its own way. */
function isRangeRefusal(error: unknown): boolean {
  return (error as { status?: number }).status === 413 || /range|too large|too many results|more than|response size/i.test(new ChainEventsError(error).message);
}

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
 * The chunks get smaller until the node accepts them, as long as that does not take too many requests.
 * The newest chunks are read first. With an `error`, the ones before the first chunk that failed are missing.
 */
export async function readLogsInChunks<T>(
  read: (fromBlock: bigint, toBlock: bigint) => Promise<T[]>,
  { fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint },
): Promise<{ logs: T[]; error?: ChainEventsError }> {
  const sizes = CHUNK_SIZES.filter((size) => size <= toBlock - fromBlock);
  let refusal: unknown;
  try {
    return { logs: await read(fromBlock, toBlock) };
  } catch (error) {
    if (toBlock - fromBlock < LOG_CHUNK_BLOCKS && !isRangeRefusal(error)) return { logs: [], error: new ChainEventsError(error) };
    refusal = error;
  }
  const newestFirst: T[][] = [];
  const result = (error?: unknown) => ({ logs: newestFirst.reverse().flat(), ...(error ? { error: new ChainEventsError(error) } : {}) });
  const chunk = async (start: bigint, end: bigint): Promise<T[]> => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await read(start > fromBlock ? start : fromBlock, end);
      } catch (error) {
        if (attempt === CHUNK_ATTEMPTS || isRangeRefusal(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 500));
      }
    }
  };
  let end = toBlock;
  while (end >= fromBlock) {
    const size = sizes[0];
    if (size === undefined || (end - fromBlock) / size >= MAX_REQUESTS) return result(refusal);
    // One alone first, to know whether the node accepts this size
    const atOnce = newestFirst.length > 0 ? CHUNKS_AT_ONCE : 1;
    const ends = Array.from({ length: atOnce }, (_, i) => end - BigInt(i) * size).filter((block) => block >= fromBlock);
    for (const answer of await Promise.allSettled(ends.map((block) => chunk(block - size + 1n, block)))) {
      if (answer.status === "rejected") {
        if (!isRangeRefusal(answer.reason)) return result(answer.reason);
        refusal = answer.reason;
        sizes.shift();
        break;
      }
      newestFirst.push(answer.value);
      end -= size;
    }
  }
  return result();
}
