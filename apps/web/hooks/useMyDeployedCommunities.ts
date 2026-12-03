"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAccount, useChainId } from "wagmi";
import { parseAbiItem } from "viem";
import type { GraphQLClient } from "graphql-request";
import { useGraphQLClient } from "../app/providers";
import { getContractAddress } from "../lib/contracts";
import {
  CommunitiesByCreatorQuery,
  type CommunitiesByCreatorQueryResult
} from "../lib/graphql/queries";
import { listSessions } from "../lib/deploy/session-store";
import {
  readPersistentCache,
  writePersistentCache
} from "../lib/deploy/persistent-cache";
import { useCachedPublicClient, type CachedPublicClient } from "./useCachedPublicClient";

const COMMUNITY_REGISTERED_EVENT = parseAbiItem(
  "event CommunityRegistered(uint256 indexed communityId, string name, address indexed creator, uint256 parentCommunityId)"
);

// The indexer is the primary source; the RPC scan is only the fallback for when it is unreachable, so its
// window stays small.
const LOOKBACK_BLOCKS = 20_000n;
const INDEXER_PAGE_SIZE = 100;
// Safety bound on pagination: a wallet never creates anywhere near this many communities.
const INDEXER_MAX_PAGES = 10;
const CHUNK_SIZE_BLOCKS = 10_000n;
const MIN_CHUNK_SIZE_BLOCKS = 250n;
const DISCOVERY_CACHE_TTL_MS = 45_000;
// Discovery is a convenience hint, never a precondition for creating a community. Whatever the RPC does,
// the loading state ends (with the session cache as fallback) within this budget. The deadline only gates the
// UI: a slow but healthy scan keeps running in the background and applies its result when it finishes, so
// its progress is never discarded.
export const DISCOVERY_DEADLINE_MS = 9_000;
// After an RPC error the hook keeps the session-cache fallback, then re-checks quietly in the background so
// the hint recovers on its own once the RPC is back. Bounded: one retry per entry, then stop.
export const DISCOVERY_RETRY_DELAYS_MS = [15_000, 30_000, 60_000] as const;

class DiscoveryCancelledError extends Error {
  constructor() {
    super("COMMUNITY_DISCOVERY_CANCELLED");
  }
}

type ScanControl = { cancelled: boolean };

// `viaFallback` is true when the indexer failed and the (bounded) RPC scan answered instead. That answer can be
// incomplete, so the indexer is still retried afterwards.
type DiscoveryResult = { ids: number[]; viaFallback: boolean };

function isPayloadTooLargeError(error: unknown): boolean {
  const message = String(error ?? "").toLowerCase();
  return message.includes("413") || message.includes("content too large") || message.includes("payload too large");
}

async function getLogsChunkedByCreator(
  publicClient: CachedPublicClient,
  chainId: number,
  deployerAddress: `0x${string}`,
  fromBlock: bigint,
  toBlock: bigint,
  control: ScanControl
) {
  const address = getContractAddress("communityRegistry", chainId);
  const logs: Array<{ args?: { communityId?: bigint } }> = [];

  async function fetchRangeAdaptive(start: bigint, end: bigint): Promise<void> {
    if (control.cancelled) throw new DiscoveryCancelledError();
    try {
      const chunkLogs = await publicClient.getLogs({
        address,
        event: COMMUNITY_REGISTERED_EVENT,
        args: { creator: deployerAddress },
        fromBlock: start,
        toBlock: end
      }, 30_000);
      logs.push(...(chunkLogs as Array<{ args?: { communityId?: bigint } }>));
      return;
    } catch (error) {
      if (!isPayloadTooLargeError(error)) {
        throw error;
      }
      const span = end - start + 1n;
      if (span <= MIN_CHUNK_SIZE_BLOCKS) {
        throw new Error("RPC_413_PAYLOAD_TOO_LARGE");
      }
      const mid = start + span / 2n;
      await fetchRangeAdaptive(start, mid - 1n);
      await fetchRangeAdaptive(mid, end);
    }
  }

  let cursor = fromBlock;
  while (cursor <= toBlock) {
    if (control.cancelled) throw new DiscoveryCancelledError();
    const end = cursor + CHUNK_SIZE_BLOCKS - 1n > toBlock ? toBlock : cursor + CHUNK_SIZE_BLOCKS - 1n;
    await fetchRangeAdaptive(cursor, end);

    cursor = end + 1n;
  }

  return logs;
}

async function fetchCommunityIdsFromIndexer(
  client: Pick<GraphQLClient, "request">,
  deployerAddress: `0x${string}`,
  chainId: number,
  control: ScanControl
): Promise<number[]> {
  const ids: number[] = [];
  let after: string | null = null;
  for (let page = 0; page < INDEXER_MAX_PAGES; page += 1) {
    if (control.cancelled) throw new DiscoveryCancelledError();
    const result: CommunitiesByCreatorQueryResult = await client.request<CommunitiesByCreatorQueryResult>(
      CommunitiesByCreatorQuery,
      { creator: deployerAddress.toLowerCase(), chainId, limit: INDEXER_PAGE_SIZE, after }
    );
    for (const node of result.communities.nodes) {
      const numericId = Number(node.id);
      if (!ids.includes(numericId)) ids.push(numericId);
    }
    const { hasNextPage, endCursor } = result.communities.pageInfo;
    if (!hasNextPage || !endCursor) break;
    after = endCursor;
  }
  return ids;
}

async function fetchCommunityIdsByCreator(
  graphqlClient: Pick<GraphQLClient, "request">,
  publicClient: CachedPublicClient,
  deployerAddress: `0x${string}`,
  chainId: number,
  control: ScanControl
): Promise<DiscoveryResult> {
  try {
    // An answer from the indexer is authoritative, empty included: no RPC request is made.
    const ids = await fetchCommunityIdsFromIndexer(graphqlClient, deployerAddress, chainId, control);
    return { ids, viaFallback: false };
  } catch (error) {
    if (error instanceof DiscoveryCancelledError) throw error;
    // The indexer request can fail after the hook went away (a timeout): do not start RPC traffic for nobody.
    if (control.cancelled) throw new DiscoveryCancelledError();
    console.warn("[useMyDeployedCommunities] Indexer unavailable, scanning the chain", {
      chainId,
      error: String(error)
    });
  }

  if (!publicClient.raw) return { ids: [], viaFallback: true };

  const cacheKey = `community-discovery:${chainId}:${deployerAddress.toLowerCase()}`;
  const cachedIds = readPersistentCache<number[]>(cacheKey);
  if (cachedIds && cachedIds.length > 0) {
    return { ids: cachedIds, viaFallback: true };
  }

  const toBlock = await publicClient.getBlockNumber(5_000);
  const fromBlock = toBlock > LOOKBACK_BLOCKS ? toBlock - LOOKBACK_BLOCKS : 0n;

  const logs = await getLogsChunkedByCreator(publicClient, chainId, deployerAddress, fromBlock, toBlock, control);

  const ids: number[] = [];
  for (let i = logs.length - 1; i >= 0; i -= 1) {
    const communityId = logs[i]?.args?.communityId;
    if (typeof communityId === "bigint") {
      const numericId = Number(communityId);
      if (!ids.includes(numericId)) ids.push(numericId);
    }
  }

  if (ids.length > 0) {
    writePersistentCache(cacheKey, ids, DISCOVERY_CACHE_TTL_MS);
  }

  return { ids, viaFallback: true };
}

function getCompletedCommunityIdsFromSessions(
  deployerAddress: `0x${string}`,
  chainId: number
): number[] {
  if (typeof window === "undefined") return [];
  const normalized = deployerAddress.toLowerCase();
  const sessions = listSessions();
  const ids: number[] = [];
  for (const s of sessions) {
    if (s.deployerAddress.toLowerCase() !== normalized) continue;
    if (s.chainId !== chainId) continue;
    if (s.status === "completed" && typeof s.communityId === "number" && !ids.includes(s.communityId)) {
      ids.push(s.communityId);
    }
  }
  return ids;
}

export function useMyDeployedCommunities() {
  const { address, status } = useAccount();
  const chainId = useChainId();
  const publicClient = useCachedPublicClient();
  const graphqlClient = useGraphQLClient();
  const [chainIds, setChainIds] = useState<number[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const inFlightRef = useRef(false);
  // The scan whose result may still be applied. Unmount (or a newer scan) supersedes it.
  const activeScanRef = useRef<ScanControl | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttemptRef = useRef(0);
  const refetchRef = useRef<(options?: { silent?: boolean }) => Promise<void>>(async () => {});

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearRetryTimer();
      if (activeScanRef.current) activeScanRef.current.cancelled = true;
      activeScanRef.current = null;
      inFlightRef.current = false;
    };
  }, [clearRetryTimer]);

  const refetch = useCallback(async (options?: { silent?: boolean }) => {
    if (inFlightRef.current) return;
    clearRetryTimer();

    if (status !== "connected" || !address) {
      setChainIds([]);
      setIsLoading(false);
      return;
    }

    inFlightRef.current = true;
    // Background retries stay quiet: the entry point never goes back to a "checking" state.
    if (!options?.silent) setIsLoading(true);
    const control: ScanControl = { cancelled: false };
    activeScanRef.current = control;

    // One bounded retry per entry in DISCOVERY_RETRY_DELAYS_MS, then stop.
    const scheduleRetry = () => {
      const delay = DISCOVERY_RETRY_DELAYS_MS[retryAttemptRef.current];
      if (delay === undefined) return;
      retryAttemptRef.current += 1;
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        void refetchRef.current({ silent: true });
      }, delay);
    };

    const onScanDone = ({ ids: fromChain, viaFallback }: DiscoveryResult) => {
      if (activeScanRef.current !== control) return;
      const fromSessions = getCompletedCommunityIdsFromSessions(address, chainId);
      const merged = [...new Set([...fromChain, ...fromSessions])];
      setChainIds(merged);
      writePersistentCache(
        `community-discovery:${chainId}:${address.toLowerCase()}`,
        merged,
        DISCOVERY_CACHE_TTL_MS
      );
      if (viaFallback) {
        // The RPC window is short: communities older than it stay missing until the indexer answers, so its
        // failure keeps the retry budget instead of resetting it.
        scheduleRetry();
      } else {
        retryAttemptRef.current = 0;
      }
    };

    const onScanFailed = (error: unknown) => {
      if (activeScanRef.current !== control) return;
      console.warn("[useMyDeployedCommunities] Falling back to session cache", {
        chainId,
        address,
        error: String(error)
      });
      setChainIds(getCompletedCommunityIdsFromSessions(address, chainId));
      scheduleRetry();
    };

    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let deadlineHit = false;
    const deadline = new Promise<void>((resolve) => {
      deadlineTimer = setTimeout(() => {
        deadlineHit = true;
        resolve();
      }, DISCOVERY_DEADLINE_MS);
    });

    const scan = fetchCommunityIdsByCreator(graphqlClient, publicClient, address, chainId, control)
      .then(onScanDone, onScanFailed)
      .finally(() => {
        clearTimeout(deadlineTimer);
        if (activeScanRef.current === control) {
          activeScanRef.current = null;
          inFlightRef.current = false;
        }
      });

    await Promise.race([scan, deadline]);
    if (control.cancelled) return;
    if (deadlineHit && activeScanRef.current === control) {
      // The scan is still running: unblock the UI with the session cache and let the scan finish quietly.
      setChainIds(getCompletedCommunityIdsFromSessions(address, chainId));
    }
    setIsLoading(false);
  }, [address, chainId, clearRetryTimer, graphqlClient, publicClient, status]);

  refetchRef.current = refetch;

  useEffect(() => {
    retryAttemptRef.current = 0;
    void refetch();
  }, [refetch]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOnline = () => {
      retryAttemptRef.current = 0;
      void refetchRef.current({ silent: true });
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  const communityIds = chainIds;
  const hasCommunities = communityIds.length > 0;

  return {
    communityIds,
    hasCommunities,
    isLoading,
    refetch
  };
}
