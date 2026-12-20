import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { saveSession } from "../../../lib/deploy/session-store";
import { createInitialSession } from "../../../lib/deploy/wizard-machine";
import { mockWagmiHooks, TestWrapper } from "../utils";

const clientState = vi.hoisted(() => {
  /** The newest block; the older ones follow the block time of `network`. */
  const getLatestBlock = vi.fn();
  const network = { secondsPerBlock: 2 };
  const getBlock = async (args?: { blockNumber?: bigint }) => {
    if (args?.blockNumber === undefined) return getLatestBlock();
    const latest = { number: 1_000_000n, timestamp: 1_800_000_000n };
    const seconds = Math.floor(Number(latest.number - args.blockNumber) * network.secondsPerBlock);
    return { number: args.blockNumber, timestamp: latest.timestamp - BigInt(seconds) };
  };
  const getLogs = vi.fn();
  // Stable identity, like the real memoized hook: a new object per render would re-trigger refetch.
  const client = { raw: { getBlock }, getLogs };
  return { getLatestBlock, network, getLogs, client };
});

const graphqlState = vi.hoisted(() => {
  const request = vi.fn();
  // Stable identity, like the memoized provider client.
  const client = { request };
  return { request, client };
});

vi.mock("../../../app/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../app/providers")>();
  return { ...actual, useGraphQLClient: () => graphqlState.client };
});

vi.mock("../../../hooks/useCachedPublicClient", () => ({
  useCachedPublicClient: () => clientState.client
}));

vi.mock("../../../lib/contracts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/contracts")>();
  return {
    ...actual,
    getContractAddress: () => "0x00000000000000000000000000000000000000c1"
  };
});

import {
  DISCOVERY_DEADLINE_MS,
  DISCOVERY_RETRY_DELAYS_MS,
  useMyDeployedCommunities
} from "../../../hooks/useMyDeployedCommunities";

const WALLET = "0xabc1230000000000000000000000000000000000" as const;

function seedCompletedSession(communityId: number) {
  const session = createInitialSession(WALLET, 84532);
  session.status = "completed";
  session.communityId = communityId;
  saveSession(session);
}

describe("useMyDeployedCommunities discovery deadline", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers();
    clientState.getLatestBlock.mockReset().mockResolvedValue({ number: 1_000_000n, timestamp: 1_800_000_000n });
    clientState.network.secondsPerBlock = 2;
    clientState.getLogs.mockReset();
    // The indexer is down unless a test says otherwise, so the RPC fallback tests below stay as they were.
    graphqlState.request.mockReset().mockRejectedValue(new Error("indexer down"));
    mockWagmiHooks({ connected: true, address: WALLET, chainId: 84532 });
    seedCompletedSession(7);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("deadline is between 8 and 10 seconds", () => {
    expect(DISCOVERY_DEADLINE_MS).toBeGreaterThanOrEqual(8_000);
    expect(DISCOVERY_DEADLINE_MS).toBeLessThanOrEqual(10_000);
  });

  it("stops loading and falls back to the session cache when getLogs hangs", async () => {
    clientState.getLogs.mockImplementation(() => new Promise(() => {}));

    const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DISCOVERY_DEADLINE_MS - 1_000);
    });
    expect(result.current.isLoading).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.communityIds).toEqual([7]);
    expect(result.current.hasCommunities).toBe(true);
  });

  it("stops loading and falls back to the session cache when getLogs is rejected", async () => {
    clientState.getLogs.mockRejectedValue(new Error("HTTP request failed: 403 forbidden"));

    const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });

    // It repeats the request before it gives up
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.communityIds).toEqual([7]);
  });

  it("keeps a slow but healthy scan running past the deadline and applies its result without restarting", async () => {
    // The refused whole range, then 2 turns of 5 s (the first chunk, and the other two together): longer than the 9 s UI deadline.
    clientState.getLogs.mockImplementation(({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      if (toBlock - fromBlock >= 10_000n) return Promise.reject(new Error("range too large"));
      const logs = toBlock === 1_000_000n ? [{ args: { communityId: 42n } }] : [];
      return new Promise((resolve) => setTimeout(() => resolve(logs), 5_000));
    });

    const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DISCOVERY_DEADLINE_MS + 100);
    });
    // The UI is unblocked with the session cache while the scan is still walking its chunks.
    expect(result.current.isLoading).toBe(false);
    expect(result.current.communityIds).toEqual([7]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    // The delayed scan finished: its collected ids are applied, with no loading flicker and no restart.
    expect([...result.current.communityIds].sort((a, b) => a - b)).toEqual([7, 42]);
    expect(result.current.isLoading).toBe(false);
    expect(clientState.getLatestBlock.mock.calls.length).toBe(1);
    expect(clientState.getLogs.mock.calls.length).toBe(4);
  });

  it("names the variable of a better node when this one cannot serve the window, and forgets it once the indexer answers", async () => {
    clientState.network.secondsPerBlock = 0.2;
    clientState.getLogs.mockImplementation(async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      if (toBlock - fromBlock >= 200n) throw new Error("eth_getLogs is limited to a 200 range");
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      return [];
    });
    const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DISCOVERY_DEADLINE_MS);
    });
    expect(result.current.communityIds).toEqual([7]);
    expect(result.current.readError).toMatch(/NEXT_PUBLIC_RPC_BASE_SEPOLIA.*200 blocks per query/);
    expect(clientState.getLogs.mock.calls.length).toBeLessThan(70);

    graphqlState.request.mockResolvedValue({ communities: { nodes: [], pageInfo: { endCursor: null, hasNextPage: false } } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DISCOVERY_RETRY_DELAYS_MS[0] + 100);
    });
    expect(result.current.readError).toBeNull();
  });

  it("stops walking the remaining chunks when the hook unmounts mid-scan", async () => {
    clientState.getLogs.mockImplementation(
      ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) =>
        toBlock - fromBlock >= 10_000n
          ? Promise.reject(new Error("range too large"))
          : new Promise((resolve) => setTimeout(() => resolve([]), 3_000))
    );

    const { unmount } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    unmount();
    const callsAtUnmount = clientState.getLogs.mock.calls.length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    // At most the request already in flight at unmount time; no further chunks.
    expect(clientState.getLogs.mock.calls.length).toBeLessThanOrEqual(callsAtUnmount + 1);
  });

  it("merges on-chain results with the session cache when the scan finishes in time", async () => {
    clientState.getLogs.mockResolvedValue([{ args: { communityId: 42n } }]);

    const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(result.current.isLoading).toBe(false);
    expect([...result.current.communityIds].sort((a, b) => a - b)).toEqual([7, 42]);
  });

  describe("recovery after the fallback (QA step 4)", () => {
    it("retries in the background and updates the communities without a reload once the RPC recovers", async () => {
      // First request stalls past the deadline and then fails (as a real RPC transport timeout would).
      clientState.getLogs
        .mockImplementationOnce(
          () => new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 20_000))
        )
        .mockResolvedValue([{ args: { communityId: 42n } }]);

      const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_DEADLINE_MS + 100);
      });
      expect(result.current.isLoading).toBe(false);
      expect(result.current.communityIds).toEqual([7]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000 + DISCOVERY_RETRY_DELAYS_MS[0] + 100);
      });
      expect([...result.current.communityIds].sort((a, b) => a - b)).toEqual([7, 42]);
      // The retry is silent: it never flips the hook back to loading.
      expect(result.current.isLoading).toBe(false);
    });

    it("keeps the retries bounded when the RPC never recovers", async () => {
      clientState.getLogs.mockRejectedValue(new Error("HTTP request failed: 403 forbidden"));

      renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60 * 60 * 1_000);
      });
      // One initial scan plus one per configured retry delay, then it stops.
      expect(clientState.getLatestBlock.mock.calls.length).toBe(1 + DISCOVERY_RETRY_DELAYS_MS.length);
    });

    it("rescans when the browser comes back online", async () => {
      clientState.getLogs.mockRejectedValue(new Error("Failed to fetch"));

      const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      expect(result.current.communityIds).toEqual([7]);

      clientState.getLogs.mockResolvedValue([{ args: { communityId: 42n } }]);
      await act(async () => {
        window.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(100);
      });
      expect([...result.current.communityIds].sort((a, b) => a - b)).toEqual([7, 42]);
    });

    it("stops retrying after unmount", async () => {
      clientState.getLogs.mockRejectedValue(new Error("HTTP request failed: 403 forbidden"));

      const { unmount } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      const callsBefore = clientState.getLatestBlock.mock.calls.length;
      unmount();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * 60 * 1_000);
      });
      expect(clientState.getLatestBlock.mock.calls.length).toBe(callsBefore);
    });
  });

  describe("indexer-first discovery", () => {
    const indexerPage = (ids: number[], next?: string) => ({
      communities: {
        nodes: ids.map((id) => ({ id })),
        pageInfo: { endCursor: next ?? null, hasNextPage: Boolean(next) }
      }
    });

    it("lists the wallet's communities from the indexer without any RPC request", async () => {
      graphqlState.request.mockResolvedValue(indexerPage([42, 9]));

      const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(result.current.isLoading).toBe(false);
      expect([...result.current.communityIds].sort((a, b) => a - b)).toEqual([7, 9, 42]);
      expect(clientState.getLatestBlock).not.toHaveBeenCalled();
      expect(clientState.getLogs).not.toHaveBeenCalled();
    });

    it("queries with the lowercased wallet address scoped to the current chain", async () => {
      graphqlState.request.mockResolvedValue(indexerPage([]));
      mockWagmiHooks({ connected: true, address: "0xABC1230000000000000000000000000000000000", chainId: 8453 });

      renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(graphqlState.request).toHaveBeenCalledTimes(1);
      expect(graphqlState.request.mock.calls[0][1]).toMatchObject({
        creator: "0xabc1230000000000000000000000000000000000",
        chainId: 8453
      });
    });

    it("follows indexer pagination until the last page", async () => {
      graphqlState.request
        .mockResolvedValueOnce(indexerPage([1, 2], "cursor-1"))
        .mockResolvedValueOnce(indexerPage([3]));

      const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(graphqlState.request.mock.calls[1][1]).toMatchObject({ after: "cursor-1" });
      expect([...result.current.communityIds].sort((a, b) => a - b)).toEqual([1, 2, 3, 7]);
    });

    it("treats an empty indexer answer as authoritative: session cache only, no RPC scan", async () => {
      graphqlState.request.mockResolvedValue(indexerPage([]));

      const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(result.current.communityIds).toEqual([7]);
      expect(clientState.getLogs).not.toHaveBeenCalled();
    });

    it.each([
      { secondsPerBlock: 2, blocks: 21_600n },
      { secondsPerBlock: 0.2, blocks: 216_000n }
    ])("falls back to an RPC scan of the last 12 hours when a block takes $secondsPerBlock s", async ({ secondsPerBlock, blocks }) => {
      clientState.network.secondsPerBlock = secondsPerBlock;
      // What the node answered: the range of a refused request is asked again in parts
      const served: Array<{ fromBlock: bigint; toBlock: bigint }> = [];
      clientState.getLogs.mockImplementation(async (range: { fromBlock: bigint; toBlock: bigint }) => {
        if (range.toBlock - range.fromBlock >= 10_000n) throw new Error("range too large");
        served.push(range);
        return [{ args: { communityId: 42n } }];
      });

      const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect([...result.current.communityIds].sort((a, b) => a - b)).toEqual([7, 42]);
      const scanned = 1_000_000n - served.at(-1)!.fromBlock;
      expect(scanned).toBeGreaterThanOrEqual(blocks);
      expect(scanned).toBeLessThanOrEqual((blocks * 12n) / 10n);
      expect(served[0].toBlock).toBe(1_000_000n);
      expect(served.reduce((sum, { fromBlock, toBlock }) => sum + toBlock - fromBlock + 1n, 0n)).toBe(scanned + 1n);
    });

    it("ends loading within the deadline when the indexer hangs and the RPC fallback is slow", async () => {
      graphqlState.request.mockImplementation(() => new Promise(() => {}));

      const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_DEADLINE_MS - 1_000);
      });
      expect(result.current.isLoading).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      expect(result.current.isLoading).toBe(false);
      expect(result.current.communityIds).toEqual([7]);
    });

    it("recovers from the indexer in the background retries without a reload", async () => {
      graphqlState.request
        .mockRejectedValueOnce(new Error("indexer down"))
        .mockResolvedValue(indexerPage([42]));
      clientState.getLogs.mockRejectedValue(new Error("HTTP request failed: 403 forbidden"));

      const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      expect(result.current.communityIds).toEqual([7]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_RETRY_DELAYS_MS[0] + 100);
      });
      expect([...result.current.communityIds].sort((a, b) => a - b)).toEqual([7, 42]);
      expect(result.current.isLoading).toBe(false);
    });

    it("starts no RPC fallback when the hook unmounts while the indexer request is pending", async () => {
      // The indexer request outlives the component and then fails with a plain error (a timeout).
      graphqlState.request.mockImplementation(
        () => new Promise((_, reject) => setTimeout(() => reject(new Error("indexer timeout")), 5_000))
      );

      const { unmount } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });

      expect(clientState.getLatestBlock).not.toHaveBeenCalled();
      expect(clientState.getLogs).not.toHaveBeenCalled();
    });

    it("keeps retrying the indexer after the RPC fallback succeeds, even with an empty list", async () => {
      // Older than the window: only the indexer knows about community 42.
      graphqlState.request
        .mockRejectedValueOnce(new Error("indexer down"))
        .mockResolvedValue(indexerPage([42]));
      clientState.getLogs.mockResolvedValue([]);

      const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(result.current.communityIds).toEqual([7]);
      expect(result.current.isLoading).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_RETRY_DELAYS_MS[0] + 100);
      });
      expect([...result.current.communityIds].sort((a, b) => a - b)).toEqual([7, 42]);
    });

    it("keeps the indexer retries bounded when only the RPC fallback ever succeeds", async () => {
      clientState.getLogs.mockResolvedValue([{ args: { communityId: 42n } }]);

      const { result } = renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect([...result.current.communityIds].sort((a, b) => a - b)).toEqual([7, 42]);

      const total = DISCOVERY_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(total + 5_000);
      });
      const callsAfterRetries = graphqlState.request.mock.calls.length;
      expect(callsAfterRetries).toBe(1 + DISCOVERY_RETRY_DELAYS_MS.length);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(600_000);
      });
      expect(graphqlState.request.mock.calls.length).toBe(callsAfterRetries);
    });

    it("does not query the indexer when the wallet is disconnected", async () => {
      mockWagmiHooks({ connected: false });

      renderHook(() => useMyDeployedCommunities(), { wrapper: TestWrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(graphqlState.request).not.toHaveBeenCalled();
    });
  });
});
