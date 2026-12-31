import { HttpRequestError, RpcRequestError, encodeAbiParameters, encodeEventTopics, type Abi, getContractAddress } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BOOTSTRAP_COORDINATOR_ABI } from "../../../../lib/deploy/compiled-abis";
import { readRoleGrants, roleHistoryProgress } from "../../../../lib/deploy/role-history";
import { steadyClient, unansweredReads } from "../../../../lib/deploy/steady-client";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const [MANAGER, TIMELOCK, DEPLOYER, STRANGER] = [1, 2, 3, 4].map(A);
const NO_ROLE = `0x${"0".repeat(64)}`;
const PROPOSER = `0x${"1".repeat(64)}`;
const rpc = (code: number, message: string) => new RpcRequestError({ body: {}, url: "http://node", error: { code, message } });
const http = (status: number, details = "") => new HttpRequestError({ url: "http://node", status, details });

type Node = {
  head?: bigint;
  created?: bigint;
  /** Most blocks per query; the error it answers above that. */
  maxRange?: bigint;
  refusal?: () => Error;
  /** Requests it accepts per second; more get a 429. */
  perSecond?: number;
  /** Blocks whose state it still has. */
  keeps?: bigint;
  /** Answers every query of events instead of the node above. */
  events?: () => Promise<unknown[]>;
  latency?: number;
  /** Leaves out the events older than this block, without an error. */
  forgetsBefore?: bigint;
  /** Answers that a contract has no code in the blocks older than this one, without an error. */
  codeFrom?: bigint;
  /** Answers the receipts instead of the node above. */
  receipt?: () => Promise<unknown>;
};
/** The transaction that created the AccessManager. */
const CREATION = `0x${"c".repeat(64)}`;

/** A node with a community created in `created`, where a stranger got PROPOSER_ROLE 10,000 blocks later. */
function node(o: Node = {}) {
  const state = { head: o.head ?? 13_000_000n };
  const created = o.created ?? 1_000_000n;
  const logs: Array<{ block: bigint; args: object; transactionHash?: string }> = [
    { block: created, args: { roleId: 0n, account: DEPLOYER }, transactionHash: CREATION },
    { block: created + 5n, args: { role: NO_ROLE, account: TIMELOCK } },
    { block: created + 10_000n, args: { role: PROPOSER, account: STRANGER } },
  ];
  const accepted: number[] = [];
  const answer = async () => {
    await new Promise((resolve) => setTimeout(resolve, o.latency ?? 100));
    if (!o.perSecond) return;
    if (accepted.filter((at) => Date.now() - at < 1000).length >= o.perSecond) throw http(429, "over rate limit");
    accepted.push(Date.now());
  };
  const client = {
    getBlockNumber: vi.fn(async () => {
      await answer();
      return state.head;
    }),
    getBytecode: vi.fn(async ({ blockNumber }: { blockNumber?: bigint }) => {
      await answer();
      if (o.keeps !== undefined && blockNumber !== undefined && blockNumber < state.head - o.keeps) throw rpc(-32000, "missing trie node");
      return (blockNumber ?? state.head) >= (o.codeFrom ?? created) ? "0x1234" : undefined;
    }),
    getContractEvents: vi.fn(async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint | "latest" }) => {
      if (o.events) return o.events();
      await answer();
      const last = toBlock === "latest" ? state.head : toBlock;
      if (o.maxRange && last - fromBlock > o.maxRange) throw (o.refusal ?? (() => rpc(-32614, "eth_getLogs is limited to a 10,000 range")))();
      return logs
        .filter(({ block }) => block >= fromBlock && block <= last && block >= (o.forgetsBefore ?? 0n))
        .map(({ block, ...log }, logIndex) => ({ transactionHash: `0x${"d".repeat(64)}`, ...log, blockNumber: block, logIndex }));
    }),
    getTransactionReceipt: vi.fn(async ({ hash }: { hash: string }) => {
      if (o.receipt) return o.receipt();
      await answer();
      return { contractAddress: hash === CREATION ? MANAGER : null };
    }),
  };
  return { client, state, logs };
}
const read = (client: object, extra: object = {}) => readRoleGrants(client as never, { accessManager: MANAGER, timelock: TIMELOCK, ...extra });

describe("readRoleGrants (SHI-348)", () => {
  beforeEach(() => void vi.useFakeTimers({ loopLimit: 200_000 }));
  afterEach(() => void vi.useRealTimers());
  const settle = async <T,>(run: Promise<T>) => {
    const started = Date.now();
    let finished = started;
    const done = run.finally(() => (finished = Date.now()));
    await vi.runAllTimersAsync();
    return { result: await done, seconds: (finished - started) / 1000 };
  };

  it("reads everything in one request where the node serves it", async () => {
    const { client } = node();
    const { result } = await settle(read(client));
    expect(result.gap).toBeUndefined();
    expect([result.accounts(0n), result.accounts(PROPOSER)]).toEqual([[DEPLOYER], [STRANGER]]);
    expect(client.getContractEvents).toHaveBeenCalledTimes(1);
  });

  describe("an AccessManager that the BootstrapCoordinator created (SHI-443)", () => {
    // The mock gives the first ADMIN_ROLE to DEPLOYER: here it is the coordinator, which created the AccessManager third
    const CREATED = getContractAddress({ from: DEPLOYER, nonce: 3n });
    const readCreated = (client: object, accessManager: string, nonce = 5) =>
      read({ ...client, getTransactionCount: vi.fn(async () => nonce) }, { accessManager });
    const receipt = (emitter: string, accessManager: string) => async () => {
      const event = (BOOTSTRAP_COORDINATOR_ABI as Abi).find((item) => item.type === "event" && item.name === "CommunityPrepared") as never as {
        inputs: { name: string; type: string; indexed: boolean }[];
      };
      const args: Record<string, string> = { operator: STRANGER, accessManager, treasurySafe: STRANGER };
      return {
        contractAddress: null,
        logs: [
          {
            address: emitter,
            topics: encodeEventTopics({ abi: BOOTSTRAP_COORDINATOR_ABI as Abi, eventName: "CommunityPrepared", args }),
            data: encodeAbiParameters(
              event.inputs.filter((input) => !input.indexed),
              event.inputs.filter((input) => !input.indexed).map((input) => args[input.name]),
            ),
          },
        ],
      };
    };

    it("accepts the event of its first admin", async () => {
      const { result } = await settle(readCreated(node({ receipt: receipt(DEPLOYER, CREATED) }).client, CREATED));
      expect(result.gap).toBeUndefined();
    });

    it("does not take it as proof when that first admin did not create the AccessManager", async () => {
      for (const [accessManager, nonce] of [[MANAGER, 5], [CREATED, 3]] as const) {
        const { result } = await settle(readCreated(node({ receipt: receipt(DEPLOYER, accessManager) }).client, accessManager, nonce));
        expect(result.gap).toContain("left out the first grants");
      }
    });

    it.each([
      ["another contract sent the event", STRANGER, CREATED],
      ["the event is about another AccessManager", DEPLOYER, STRANGER],
    ])("does not take it as proof when %s", async (_name, emitter, accessManager) => {
      const { result } = await settle(readCreated(node({ receipt: receipt(emitter, accessManager) }).client, CREATED));
      expect(result.gap).toContain("left out the first grants");
    });
  });

  it.each([
    ["a range limit", () => rpc(-32614, "eth_getLogs is limited to a 10,000 range")],
    ["a limit of results", () => rpc(-32005, "query returned more than 10000 results")],
    ["a bad request", () => http(400, "block range too large")],
  ])("reads a month of Base in parts when the node answers %s, and finds an old grant", async (_name, refusal) => {
    const { client } = node({ maxRange: 10_000n, refusal });
    const { result, seconds } = await settle(read(client));
    expect(result.gap).toBeUndefined();
    expect(result.accounts(PROPOSER)).toEqual([STRANGER]);
    expect(seconds).toBeLessThan(30);
    const first = client.getContractEvents.mock.calls.slice(1).map(([call]) => call.fromBlock).reduce((a, b) => (a < b ? a : b));
    expect(first).toBeGreaterThan(900_000n); // from the creation of the AccessManager, not from block 0
    expect(first).toBeLessThanOrEqual(1_000_000n);
  });

  it("adapts to a smaller range, and to a node that also limits the requests", async () => {
    const { client } = node({ maxRange: 2_000n, perSecond: 40, created: 11_000_000n });
    const { result, seconds } = await settle(read(client));
    expect(result.gap).toBeUndefined();
    expect(result.accounts(PROPOSER)).toEqual([STRANGER]);
    expect(seconds).toBeLessThan(90);
  });

  it("the next read asks only for the new blocks, and one that stopped goes on where it was", async () => {
    const { client, state, logs } = node({ maxRange: 10_000n });
    await settle(read(client));
    const before = client.getContractEvents.mock.calls.length;
    logs.push({ block: state.head + 50n, args: { roleId: 0n, account: STRANGER } });
    state.head += 100n;
    const { result } = await settle(read(client));
    expect(result.accounts(0n)).toEqual([DEPLOYER, STRANGER]);
    expect(client.getContractEvents.mock.calls.length - before).toBeLessThan(3);

    const stops = node({ maxRange: 10_000n });
    const serve = stops.client.getContractEvents.getMockImplementation()!;
    let served = 0;
    stops.client.getContractEvents.mockImplementation(async (call) => {
      if (++served > 600) throw http(429);
      return serve(call);
    });
    expect((await settle(read(stops.client))).result.gap).toMatch(/did not answer.* % .*kept/);
    stops.client.getContractEvents.mockClear().mockImplementation(serve);
    expect((await settle(read(stops.client))).result.gap).toBeUndefined();
    expect(stops.client.getContractEvents.mock.calls.length).toBeLessThan(800); // of some 1,200 parts
  });

  it("two reads at once do not take the parts of each other for read", async () => {
    const { client } = node({ maxRange: 10_000n });
    const { result } = await settle(Promise.all([read(client), read(client)]));
    for (const { gap, accounts } of result) expect([gap, accounts(PROPOSER)]).toEqual([undefined, [STRANGER]]);
  });

  it("starts at the block of the deployment when it is known, without old state", async () => {
    const { client } = node({ maxRange: 10_000n, keeps: 128n });
    const { result } = await settle(read(client, { createdAt: async () => 1_000_000n }));
    expect(result.gap).toBeUndefined();
    expect(client.getBytecode).not.toHaveBeenCalled();
  });

  it.each([
    ["does not keep the old state", { maxRange: 10_000n, keeps: 128n }, /does not keep the old state/, 10],
    ["refuses every query", { events: async () => Promise.reject(rpc(-32601, "method not available")) }, /refused/, 15],
    ["limits every query", { events: async () => Promise.reject(http(429)) }, /did not answer/, 25],
    ["never answers a query", { events: () => new Promise<never>(() => undefined) }, /did not answer/, 60],
    ["leaves out the first grants without an error", { forgetsBefore: 2_000_000n }, /left out/, 10],
  ] as [string, Node, RegExp, number][])("says what is missing when the node %s, in less than a minute", async (_name, o, gap, limit) => {
    const { client } = node(o);
    const steady = steadyClient(client);
    const { result, seconds } = await settle(read(steady));
    expect(result.gap).toMatch(gap);
    expect(seconds).toBeLessThan(limit);
    expect(unansweredReads(steady)).toBe(0); // the rest of the checks can still be read
  });

  /** The node of the reproduced case: the history it serves starts in the grant of PROPOSER_ROLE to the stranger. */
  const withLaterAdmins = (o: Node) => {
    const limited = node(o);
    limited.logs.push(
      { block: 1_020_000n, args: { roleId: 0n, account: TIMELOCK } },
      { block: 1_030_000n, args: { role: NO_ROLE, account: DEPLOYER } },
    );
    return limited;
  };

  it.each([
    ["in one query", {}],
    ["in parts", { maxRange: 10_000n }],
  ])("does not take later admin grants for the first ones, %s", async (_name, o) => {
    const { client, logs } = withLaterAdmins({ ...o, forgetsBefore: 1_010_001n });
    expect((await settle(read(client))).result.gap).toMatch(/left out the first grants/);

    // Only one of the two contracts shows its first grant
    logs.push({ block: 1_040_000n, args: { role: NO_ROLE, account: TIMELOCK } });
    expect((await settle(read(client))).result.gap).toMatch(/left out the first grants/);
    const noTimelock = withLaterAdmins(o);
    noTimelock.logs.splice(1, 1);
    expect((await settle(read(noTimelock.client))).result.gap).toMatch(/left out the first grants/);
    expect((await settle(read(withLaterAdmins(o).client))).result.gap).toBeUndefined();
  });

  it("says that the node keeps no old state when it answers that the old blocks have no code", async () => {
    const { client } = withLaterAdmins({ maxRange: 10_000n, codeFrom: 12_900_000n });
    expect((await settle(read(client))).result.gap).toMatch(/keeps no old state/);
    // With the block of the deployment there is no need for old state
    const known = withLaterAdmins({ maxRange: 10_000n, codeFrom: 12_900_000n });
    expect((await settle(read(known.client, { createdAt: async () => 1_000_000n }))).result.gap).toBeUndefined();
  });

  it.each([
    ["does not have it", async () => Promise.reject(new Error("receipt not found")), /does not have the receipt/],
    ["is busy", async () => Promise.reject(http(429)), /^the node did not answer about the receipt of the transaction that created the AccessManager$/],
  ])("says that the receipt of the creation is missing when the node %s, and keeps what it read", async (_name, receipt, gap) => {
    const o: Node = { maxRange: 10_000n, receipt };
    const { client } = node(o);
    expect((await settle(read(client))).result.gap).toMatch(gap);
    o.receipt = undefined;
    const before = client.getContractEvents.mock.calls.length;
    expect((await settle(read(client))).result.gap).toBeUndefined();
    expect(client.getContractEvents.mock.calls.length - before).toBeLessThan(3);
    // Proved once: not asked again
    const receipts = client.getTransactionReceipt.mock.calls.length;
    await settle(read(client));
    expect(client.getTransactionReceipt).toHaveBeenCalledTimes(receipts);
  });

  it("reads only once when parts are not wanted", async () => {
    const { client } = node({ maxRange: 10_000n });
    const { result } = await settle(read(client, { parts: false }));
    expect(result.gap).toBeDefined();
    expect(client.getContractEvents).toHaveBeenCalledTimes(1);
  });

  it("tells how much of a long read is done", async () => {
    const seen: Array<ReturnType<typeof roleHistoryProgress.get>> = [];
    const stop = roleHistoryProgress.subscribe(() => seen.push(roleHistoryProgress.get()));
    await settle(read(node({ maxRange: 10_000n }).client));
    stop();
    const percents = seen.filter((value) => value !== undefined).map(({ percent }) => percent);
    expect(percents.length).toBeGreaterThan(50);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(seen.at(-1)).toBeUndefined();
    expect(seen.some((value) => value?.slow)).toBe(false);
  });

  // Base Sepolia: 0.2 seconds per block, and nodes that serve 500 or 200 blocks per query
  it.each([
    ["1 hour", 18_000n, 500n, 20, 15],
    ["1 day", 432_000n, 500n, 20, 75],
    ["1 week", 3_024_000n, 500n, 20, 480],
    ["1 day", 432_000n, 200n, 20, 180],
  ])("reads %s (%d blocks) in parts of %d at %d requests per second", async (age, blocks, maxRange, perSecond, limit) => {
    const { client } = node({ head: 20_000_000n, created: 20_000_000n - blocks, maxRange: maxRange - 1n, perSecond });
    const { result, seconds } = await settle(read(client));
    console.info(`role history of ${age}, parts of ${maxRange}, ${perSecond} requests/s: ${Math.round(seconds)} s, ${client.getContractEvents.mock.calls.length} queries`);
    expect(result.gap).toBeUndefined();
    expect(result.accounts(PROPOSER)).toEqual([STRANGER]);
    expect(seconds).toBeLessThan(limit);
  });

  it("says from the start that a read will be too long, and goes on while the node answers", async () => {
    const seen: Array<{ at: number; value: ReturnType<typeof roleHistoryProgress.get> }> = [];
    const started = Date.now();
    const stop = roleHistoryProgress.subscribe(() => seen.push({ at: (Date.now() - started) / 1000, value: roleHistoryProgress.get() }));
    // 6,000 queries of 1 second each, 8 at once
    const { client } = node({ head: 20_000_000n, created: 18_800_000n, maxRange: 199n, latency: 1_000 });
    const { result, seconds } = await settle(read(client));
    stop();
    expect(result.gap).toBeUndefined();
    expect(seconds).toBeGreaterThan(600);
    const warned = seen.find(({ value }) => value?.slow)!;
    expect(warned.at).toBeLessThan(30);
    expect(warned.value).toMatchObject({ percent: 0, blocksPerQuery: 200 });
    expect(warned.value!.minutesLeft).toBeGreaterThan(10);
  });

  it("a short failure in the middle of a long read does not stop it", async () => {
    const { client } = node({ maxRange: 10_000n });
    const serve = client.getContractEvents.getMockImplementation()!;
    let served = 0;
    let silent = 0;
    client.getContractEvents.mockImplementation(async (call) => {
      if (++served === 300) silent = Date.now() + 12_000;
      if (Date.now() < silent) throw http(503);
      return serve(call);
    });
    expect((await settle(read(client))).result.gap).toBeUndefined();
  });
});
