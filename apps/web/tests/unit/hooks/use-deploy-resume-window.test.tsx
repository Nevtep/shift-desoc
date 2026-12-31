import { act, renderHook } from "@testing-library/react";
import { HttpRequestError } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockWagmiHooks, TestWrapper } from "../utils";

const DAY = 86_400;
const HEAD = 300_000_000n;
const NOW = 1_800_000_000;

/** A network with a steady block time, whose node serves at most `maxRange` blocks of events per request. */
const net = vi.hoisted(() => ({ secondsPerBlock: 0.2, maxRange: 10_000n, registeredAt: 0n, failures: 0, inFlight: 0, peak: 0, requests: 0 }));

vi.mock("../../../hooks/useCachedPublicClient", () => {
  const raw = {
    getBlock: async (args?: { blockNumber?: bigint }) => {
      const number = args?.blockNumber ?? HEAD;
      return { number, timestamp: BigInt(Math.floor(NOW - Number(HEAD - number) * net.secondsPerBlock)) };
    },
  };
  const getLogs = async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
    net.requests += 1;
    net.inFlight += 1;
    net.peak = Math.max(net.peak, net.inFlight);
    await Promise.resolve();
    net.inFlight -= 1;
    if (toBlock - fromBlock + 1n > net.maxRange) throw new Error("query exceeds max block range");
    if (net.failures > 0) {
      net.failures -= 1;
      throw new HttpRequestError({ url: "http://node", status: 429 });
    }
    return fromBlock <= net.registeredAt && net.registeredAt <= toBlock ? [{ args: { communityId: 12n } }] : [];
  };
  const client = { raw, getLogs };
  return { useCachedPublicClient: () => client };
});

import { useDeployResume } from "../../../hooks/useDeployResume";

const WALLET = "0xabc1230000000000000000000000000000000000";
const UNFINISHED = { modules: { valuableActionRegistryMatches: false }, vptInitialized: false, roles: {} } as never;

describe("resuming a deployment paused for days, from another browser (SHI-349)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.stubEnv("NEXT_PUBLIC_COMMUNITY_REGISTRY", "0x1111111111111111111111111111111111111111");
    Object.assign(net, { secondsPerBlock: 0.2, maxRange: 10_000n, failures: 0, inFlight: 0, peak: 0, requests: 0 });
    mockWagmiHooks({ connected: true, address: WALLET, chainId: 84532 });
  });

  const resume = async (daysAgo: number) => {
    net.registeredAt = HEAD - BigInt(Math.floor((daysAgo * DAY) / net.secondsPerBlock));
    const { result } = renderHook(() => useDeployResume(async () => UNFINISHED), { wrapper: TestWrapper });
    return result.current.resume();
  };

  it.each([0.2, 0.287, 2, 12])("finds it after a week with a block every %s seconds", async (secondsPerBlock) => {
    net.secondsPerBlock = secondsPerBlock;
    expect(await resume(7)).toMatchObject({ communityId: 12 });
  });

  it("asks for at most a million blocks at a time when the node serves the whole range", async () => {
    net.maxRange = HEAD + 1n;
    expect(await resume(7)).toMatchObject({ communityId: 12 });
    expect(net.requests).toBeLessThanOrEqual(6);
  });

  it("adapts to a node that serves fewer blocks, while the requests stay reasonable", async () => {
    Object.assign(net, { secondsPerBlock: 12, maxRange: 200n });
    expect(await resume(7)).toMatchObject({ communityId: 12 });
    expect(net.requests).toBeLessThan(600);
  });

  it("names the variable of a better node when this one needs too many requests", async () => {
    net.maxRange = 200n;
    const { result } = renderHook(() => useDeployResume(async () => UNFINISHED), { wrapper: TestWrapper });
    await act(async () => expect(await result.current.resume()).toBeNull());
    expect(result.current.error).toMatch(/NEXT_PUBLIC_RPC_BASE_SEPOLIA.*eth_getLogs.*10,000.*about \d+ minutes.*200 blocks per query/);
    expect(net.requests).toBeLessThan(12);
  });

  it("keeps few requests at once, and repeats the ones the node did not answer", async () => {
    net.failures = 2;
    vi.useFakeTimers();
    net.registeredAt = HEAD - 7n * 432_000n;
    const { result } = renderHook(() => useDeployResume(async () => UNFINISHED), { wrapper: TestWrapper });
    const found = result.current.resume();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    vi.useRealTimers();
    expect(await found).toMatchObject({ communityId: 12 });
    expect(net.peak).toBeLessThanOrEqual(10);
    expect(net.peak).toBeGreaterThan(1);
  });
});
