import { describe, expect, it, vi } from "vitest";

import {
  classifyOperation,
  loadPendingOperations,
  lookupOperation,
  parseScheduleInput,
  type PendingOperation,
} from "../../../lib/access-delay/operations";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const ME = A(0xa1);
const OTHER = A(0xb2);

describe("classifyOperation", () => {
  const base = { schedule: 1_000n, expiration: 604_800n, caller: ME, wallet: ME };
  it("is none when nothing is scheduled (executed or canceled)", () => {
    expect(classifyOperation({ ...base, schedule: 0n, now: 5_000n }).status).toBe("none");
  });
  it("waits before the ETA and cannot execute", () => {
    const r = classifyOperation({ ...base, now: 999n });
    expect(r).toMatchObject({ status: "waiting", canExecute: false, reason: "notReady", secondsLeft: 1n });
  });
  it("is ready at the ETA for the scheduling caller", () => {
    expect(classifyOperation({ ...base, now: 1_000n })).toMatchObject({ status: "ready", canExecute: true });
  });
  it("is ready but not executable by a different wallet", () => {
    expect(classifyOperation({ ...base, now: 2_000n, wallet: OTHER })).toMatchObject({ status: "ready", canExecute: false, reason: "notCaller" });
  });
  it("is not executable without a connected wallet", () => {
    expect(classifyOperation({ ...base, now: 2_000n, wallet: undefined })).toMatchObject({ canExecute: false, reason: "notCaller" });
  });
  it("expires strictly after schedule + expiration", () => {
    expect(classifyOperation({ ...base, now: 1_000n + 604_800n }).status).toBe("ready");
    expect(classifyOperation({ ...base, now: 1_000n + 604_800n + 1n })).toMatchObject({ status: "expired", canExecute: false, reason: "expired" });
  });
  it("compares the caller case-insensitively", () => {
    expect(classifyOperation({ ...base, now: 2_000n, wallet: ME.toUpperCase().replace("0X", "0x") as `0x${string}` }).canExecute).toBe(true);
  });
});

describe("parseScheduleInput", () => {
  it("accepts a valid target, calldata and no time (earliest = 0)", () => {
    expect(parseScheduleInput({ target: A(9), data: "0xdeadbeef", when: "" })).toEqual({ ok: true, target: A(9), data: "0xdeadbeef", when: 0 });
  });
  it("converts a datetime to unix seconds", () => {
    const r = parseScheduleInput({ target: A(9), data: "0x12", when: "2030-01-01T00:00:00Z" });
    expect(r).toMatchObject({ ok: true, when: Math.floor(Date.parse("2030-01-01T00:00:00Z") / 1000) });
  });
  it("rejects an invalid target, invalid or empty calldata, and an invalid time", () => {
    expect(parseScheduleInput({ target: "0x123", data: "0x12", when: "" })).toEqual({ ok: false, reason: "invalidTarget" });
    expect(parseScheduleInput({ target: A(9), data: "12", when: "" })).toEqual({ ok: false, reason: "invalidData" });
    expect(parseScheduleInput({ target: A(9), data: "0x", when: "" })).toEqual({ ok: false, reason: "invalidData" });
    expect(parseScheduleInput({ target: A(9), data: "0xabc", when: "" })).toEqual({ ok: false, reason: "invalidData" });
    expect(parseScheduleInput({ target: A(9), data: "0x12", when: "not a date" })).toEqual({ ok: false, reason: "invalidWhen" });
  });
});

describe("loadPendingOperations", () => {
  const ev = (id: string, caller: `0x${string}`, target: `0x${string}`, data: `0x${string}`, schedule: bigint, nonce = 1) => ({
    args: { operationId: id, nonce, schedule, caller, target, data },
  });
  const closed = (id: string, nonce = 1) => ({ args: { operationId: id, nonce } });
  type Logs = { scheduled?: ReturnType<typeof ev>[]; executed?: ReturnType<typeof closed>[]; canceled?: ReturnType<typeof closed>[] };

  /** A network with 3,000,000 blocks, whose node serves `maxRange` blocks per request and nothing before `failFrom`. */
  function client(
    logs: Logs,
    live: Record<string, bigint>,
    opts: { failFrom?: bigint; secondsPerBlock?: number; maxRange?: bigint; scheduledAt?: bigint } = {},
  ) {
    const head = 3_000_000n;
    const net = { inFlight: 0, peak: 0 };
    const named = (eventName: string, found: object[] = []) => found.map((log) => ({ eventName, ...log }));
    return {
      net,
      getBlock: vi.fn(async (args?: { blockNumber?: bigint }) => {
        const number = args?.blockNumber ?? head;
        const age = Math.floor(Number(head - number) * (opts.secondsPerBlock ?? 0.1));
        return { number, timestamp: 300_000_000_000n - BigInt(age) };
      }),
      getLogs: vi.fn(async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        net.peak = Math.max(net.peak, ++net.inFlight);
        await Promise.resolve();
        net.inFlight -= 1;
        if (toBlock - fromBlock >= (opts.maxRange ?? 10_000n)) throw new Error("range too large");
        if (opts.failFrom !== undefined && fromBlock < opts.failFrom) throw new Error("range too old");
        const at = opts.scheduledAt ?? head;
        if (at < fromBlock || at > toBlock) return [];
        return [...named("OperationScheduled", logs.scheduled), ...named("OperationExecuted", logs.executed), ...named("OperationCanceled", logs.canceled)];
      }),
      readContract: vi.fn(async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
        if (functionName === "hashOperation") return `0xid-${String(args[2])}`;
        if (functionName === "getSchedule") return live[String(args[0])] ?? 0n;
        if (functionName === "expiration") return 604_800n;
        throw new Error("unexpected");
      }),
    };
  }
  const NOW = 2_000_000n;
  const load = (c: unknown, extra: object = {}) => loadPendingOperations(c as never, { accessManager: A(1), nowSeconds: NOW, ...extra });

  it("lists only operations still scheduled on chain, with live ETA", async () => {
    const c = client({ scheduled: [ev("0xa", ME, A(9), "0x01", 1_999_000n), ev("0xb", ME, A(9), "0x02", 1_999_500n)], executed: [closed("0xb")] }, { "0xid-0x01": 2_000_100n });
    const result = await load(c);
    expect(result.operations.map((o: PendingOperation) => o.data)).toEqual(["0x01"]);
    expect(result.operations[0]).toMatchObject({ caller: ME, target: A(9), schedule: 2_000_100n, operationId: "0xid-0x01" });
    expect(result.truncated).toBe(false);
  });

  it("drops canceled and executed operations by event", async () => {
    const c = client({ scheduled: [ev("0xa", ME, A(9), "0x01", 1_999_000n), ev("0xb", ME, A(9), "0x02", 1_999_000n)], canceled: [closed("0xa")], executed: [closed("0xb")] }, {});
    expect((await load(c)).operations).toEqual([]);
  });

  it("keeps an expired but never executed/canceled operation (getSchedule reads 0) so it can be canceled", async () => {
    const eta = NOW - 604_800n - 100n;
    const c = client({ scheduled: [ev("0xa", ME, A(9), "0x01", eta)] }, {}); // live schedule 0: expired
    const result = await load(c);
    expect(result.operations).toHaveLength(1);
    expect(result.operations[0]).toMatchObject({ schedule: eta });
    expect(classifyOperation({ schedule: result.operations[0].schedule, now: NOW, expiration: result.expiration, caller: ME, wallet: ME }).status).toBe("expired");
  });

  it("does not resurrect a stale nonce: a rescheduled operation uses its latest nonce and is closed by that nonce only", async () => {
    const c = client({ scheduled: [ev("0xa", ME, A(9), "0x01", 1_000_000n, 1), ev("0xa", ME, A(9), "0x01", 1_999_800n, 2)], executed: [closed("0xa", 2)] }, {});
    expect((await load(c)).operations).toEqual([]);
  });

  it("keeps one entry per operation id", async () => {
    const c = client({ scheduled: [ev("0xa", ME, A(9), "0x01", 1_999_900n, 1), ev("0xa", ME, A(9), "0x01", 1_999_950n, 2)] }, { "0xid-0x01": 2_000_100n });
    expect((await load(c)).operations).toHaveLength(1);
  });

  describe("window of events (SHI-349)", () => {
    const one = { scheduled: [ev("0xa", ME, A(9), "0x01", 1_999_900n)] };
    const live = { "0xid-0x01": 2_000_100n };

    it.each([0.2, 0.287, 2])("finds an operation scheduled 4.5 days ago with a block every %s s, few requests at once", async (secondsPerBlock) => {
      const scheduledAt = 3_000_000n - BigInt(Math.floor((4.5 * 86_400) / secondsPerBlock));
      const c = client(one, live, { secondsPerBlock, scheduledAt });
      expect((await load(c)).operations).toHaveLength(1);
      expect(c.net.peak).toBeGreaterThan(1);
      expect(c.net.peak).toBeLessThanOrEqual(10);
    });

    it("asks for a million blocks at a time when the node serves them", async () => {
      const c = client(one, live, { secondsPerBlock: 0.2, maxRange: 10_000_000n });
      expect((await load(c)).operations).toHaveLength(1);
      expect(c.getLogs).toHaveBeenCalledTimes(3);
    });

    it.each([2_000n, 1_000n, 500n, 200n])("reads the same with a node that serves %s blocks per request", async (maxRange) => {
      const c = client(one, live, { secondsPerBlock: 12, maxRange, scheduledAt: 2_970_000n });
      const result = await load(c);
      expect(result.operations).toHaveLength(1);
      expect(result.readError).toBeUndefined();
      expect(c.net.peak).toBeLessThanOrEqual(10);
    });

    it("does not send thousands of requests to a node with a small limit, and says why", async () => {
      const c = client(one, live, { secondsPerBlock: 0.2, maxRange: 200n });
      const result = await load(c);
      expect(c.getLogs.mock.calls.length).toBeLessThan(12);
      expect(result.truncated).toBe(true);
      expect(String(result.readError)).toMatch(/about \d+ minutes.*200 blocks per query/);
    });

    it("says the list may be incomplete when the window does not reach block 0", async () => {
      expect((await load(client(one, live, { secondsPerBlock: 2 }))).truncated).toBe(true);
    });

    it("says so too when older events cannot be read, and keeps the recent ones", async () => {
      vi.useFakeTimers();
      const loading = load(client(one, live, { failFrom: 2_950_000n }));
      await vi.runAllTimersAsync();
      const result = await loading;
      vi.useRealTimers();
      expect(result.truncated).toBe(true);
      expect(result.operations).toHaveLength(1);
    });
  });
});

describe("lookupOperation (manual lookup)", () => {
  it("finds an expired, uncanceled operation by its events", async () => {
    const eta = 2_000_000n - 604_800n - 5n;
    const c = {
      getBlock: async () => ({ number: 100n, timestamp: 100n }),
      getLogs: async () => [{ eventName: "OperationScheduled", args: { operationId: "0xid", nonce: 1, schedule: eta, caller: ME, target: A(9), data: "0x01" } }],
      readContract: async ({ functionName }: { functionName: string }) => (functionName === "hashOperation" ? "0xid" : functionName === "expiration" ? 604_800n : 0n),
    };
    const op = await lookupOperation(c as never, { accessManager: A(1), caller: ME, target: A(9), data: "0x01", nowSeconds: 2_000_000n });
    expect(op?.operation).toMatchObject({ operationId: "0xid", schedule: eta });
  });
  it("reads getSchedule directly first: a live operation is found even when its event is outside the window or logs fail", async () => {
    const c = {
      getBlock: async () => ({ number: 100n, timestamp: 100n }),
      getLogs: async () => {
        throw new Error("logs unavailable");
      },
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "hashOperation" ? "0xid" : functionName === "expiration" ? 604_800n : functionName === "getSchedule" ? 2_000_300n : 0n,
    };
    const found = await lookupOperation(c as never, { accessManager: A(1), caller: ME, target: A(9), data: "0x01", nowSeconds: 2_000_000n });
    expect(found?.operation).toMatchObject({ operationId: "0xid", schedule: 2_000_300n, caller: ME, target: A(9), data: "0x01" });
    expect(classifyOperation({ schedule: found!.operation.schedule, now: 2_000_000n, expiration: found!.expiration, caller: ME, wallet: ME }).status).toBe("waiting");
  });
  it("does not say that an operation is not scheduled when the events could not be read", async () => {
    const c = {
      getBlock: async () => ({ number: 100n, timestamp: 100n }),
      getLogs: async () => {
        throw new Error("logs unavailable");
      },
      readContract: async ({ functionName }: { functionName: string }) => (functionName === "hashOperation" ? "0xid" : functionName === "expiration" ? 604_800n : 0n),
    };
    await expect(lookupOperation(c as never, { accessManager: A(1), caller: ME, target: A(9), data: "0x01", nowSeconds: 2_000_000n })).rejects.toThrow("the node refused even the shortest query of events");
  });
  it("asks the network about the requested operation only, so another one that cannot be read does not stop it", async () => {
    const scheduled = (operationId: string, data: string, schedule: bigint) => ({ eventName: "OperationScheduled", args: { operationId, nonce: 1, schedule, caller: ME, target: A(9), data } });
    const eta = 2_000_000n - 604_800n - 5n;
    const reads: string[] = [];
    const c = {
      getBlock: async () => ({ number: 100n, timestamp: 100n }),
      getLogs: async () => [scheduled("0xOTHER", "0x02", eta), scheduled("0xID", "0x01", eta), scheduled("0xthird", "0x03", eta)],
      readContract: async ({ functionName, args = [] }: { functionName: string; args?: readonly unknown[] }) => {
        const about = String(functionName === "hashOperation" ? args[2] : (args[0] ?? ""));
        reads.push(`${functionName} ${about}`.trim());
        if (!["0x01", "0xid", ""].includes(about)) throw new Error("the node refused a read of another operation");
        return functionName === "hashOperation" ? "0xid" : functionName === "expiration" ? 604_800n : 0n;
      },
    };
    const op = await lookupOperation(c as never, { accessManager: A(1), caller: ME, target: A(9), data: "0x01", nowSeconds: 2_000_000n });
    expect(op?.operation).toMatchObject({ operationId: "0xid", data: "0x01", schedule: eta });
    expect(reads).toEqual(["hashOperation 0x01", "getSchedule 0xid", "expiration", "hashOperation 0x01", "getSchedule 0xid"]);
  });
  it("returns null when nothing is scheduled or it was executed", async () => {
    const c = {
      getBlock: async () => ({ number: 100n, timestamp: 100n }),
      getLogs: async () => [
        { eventName: "OperationScheduled", args: { operationId: "0xid", nonce: 1, schedule: 5n, caller: ME, target: A(9), data: "0x01" } },
        { eventName: "OperationExecuted", args: { operationId: "0xid", nonce: 1 } },
      ],
      readContract: async ({ functionName }: { functionName: string }) => (functionName === "hashOperation" ? "0xid" : functionName === "expiration" ? 604_800n : 0n),
    };
    expect(await lookupOperation(c as never, { accessManager: A(1), caller: ME, target: A(9), data: "0x01", nowSeconds: 2_000_000n })).toBeNull();
  });
});
