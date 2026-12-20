export type EngagementReadinessStatus = "healthy" | "lagging" | "unavailable";

export type EngagementReadiness = {
  status: EngagementReadinessStatus;
  indexedBlock: string | null;
  chainHeadBlock: string | null;
  blockLag: string | null;
  indexedAt: string | null;
  details: string;
};

/** Beyond this the Manager must say the projection is lagging. In time: how long a block takes depends on the network. */
const ENGAGEMENT_READINESS_LAG_SECONDS = 200;

const FETCH_TIMEOUT_MS = 3_000;

/** `timestamp` in unix seconds. */
export type ReadinessBlock = { number: bigint; timestamp: number };

export type DeriveEngagementReadinessInput = {
  /** Block the indexer itself has processed up to (ponder sync checkpoint), null if unknown. */
  indexedBlock: ReadinessBlock | null;
  /** Current chain head from the RPC, null if unreachable. */
  chainHeadBlock: ReadinessBlock | null;
  /** Timestamp of the latest engagement/juror projection write for the community, null if none. */
  latestActivityAt: Date | null;
};

export function deriveEngagementReadiness(input: DeriveEngagementReadinessInput): EngagementReadiness {
  const { indexedBlock, chainHeadBlock, latestActivityAt } = input;
  const base = {
    indexedBlock: indexedBlock === null ? null : indexedBlock.number.toString(),
    chainHeadBlock: chainHeadBlock === null ? null : chainHeadBlock.number.toString(),
    indexedAt: latestActivityAt ? latestActivityAt.toISOString() : null,
  };

  if (indexedBlock === null || chainHeadBlock === null) {
    return {
      ...base,
      status: "unavailable",
      blockLag: null,
      details: "Indexer progress or chain head could not be determined.",
    };
  }

  const lag = chainHeadBlock.number > indexedBlock.number ? chainHeadBlock.number - indexedBlock.number : 0n;
  const lagging = chainHeadBlock.timestamp - indexedBlock.timestamp > ENGAGEMENT_READINESS_LAG_SECONDS;
  return {
    ...base,
    status: lagging ? "lagging" : "healthy",
    blockLag: lag.toString(),
    details: lagging
      ? `Indexer is ${lag} blocks behind the chain head.`
      : "Indexer is caught up with the chain head.",
  };
}

type FetchLike = typeof fetch;

/** Reads the indexed block for `network` from ponder's built-in GET /status. */
export async function fetchIndexedBlock(
  statusUrl: string,
  network: string,
  fetchImpl: FetchLike = fetch
): Promise<ReadinessBlock | null> {
  try {
    const res = await fetchImpl(statusUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const body = (await res.json()) as Record<string, { block?: { number?: number; timestamp?: number } | null } | undefined>;
    const block = body?.[network]?.block;
    return Number.isSafeInteger(block?.number) && Number.isSafeInteger(block?.timestamp)
      ? { number: BigInt(block!.number!), timestamp: block!.timestamp! }
      : null;
  } catch {
    return null;
  }
}

export async function fetchChainHeadBlock(rpcUrl: string, fetchImpl: FetchLike = fetch): Promise<ReadinessBlock | null> {
  try {
    const res = await fetchImpl(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["latest", false] }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const { result } = (await res.json()) as { result?: { number?: unknown; timestamp?: unknown } | null };
    const isHex = (value: unknown): value is string => typeof value === "string" && /^0x[0-9a-fA-F]+$/.test(value);
    return isHex(result?.number) && isHex(result?.timestamp) ? { number: BigInt(result.number), timestamp: Number(result.timestamp) } : null;
  } catch {
    return null;
  }
}
