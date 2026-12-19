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

  function client(logs: Logs, live: Record<string, bigint>, opts: { failFrom?: bigint } = {}) {
    return {
      getBlockNumber: vi.fn(async () => 100_000n),
      getLogs: vi.fn(async ({ fromBlock, event }: { fromBlock: bigint; event: { name: string } }) => {
        if (opts.failFrom !== undefined && fromBlock < opts.failFrom) throw new Error("range too large");
        if (event.name === "OperationScheduled") return logs.scheduled ?? [];
        if (event.name === "OperationExecuted") return logs.executed ?? [];
        return logs.canceled ?? [];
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

  it("marks the result truncated when an older log chunk cannot be read, keeping what it got", async () => {
    const c = client({ scheduled: [ev("0xa", ME, A(9), "0x01", 1_999_900n)] }, { "0xid-0x01": 2_000_100n }, { failFrom: 50_000n });
    const result = await load(c, { chunkSize: 10_000n, maxChunks: 10 });
    expect(result.truncated).toBe(true);
    expect(result.operations).toHaveLength(1);
  });

  it("is truncated when the window ends before block 0 (older operations may be hidden)", async () => {
    const c = client({ scheduled: [ev("0xa", ME, A(9), "0x01", 1_999_900n)] }, { "0xid-0x01": 2_000_100n });
    expect((await load(c, { chunkSize: 10_000n, maxChunks: 5 })).truncated).toBe(true);
  });

  it("is complete when it reaches the known earliest block (deployment block)", async () => {
    const c = client({ scheduled: [ev("0xa", ME, A(9), "0x01", 1_999_900n)] }, { "0xid-0x01": 2_000_100n });
    expect((await load(c, { chunkSize: 10_000n, maxChunks: 5, earliestBlock: 60_000n })).truncated).toBe(false);
  });
});

describe("lookupOperation (manual lookup)", () => {
  it("finds an expired, uncanceled operation by its events", async () => {
    const eta = 2_000_000n - 604_800n - 5n;
    const c = {
      getBlockNumber: async () => 100n,
      getLogs: async ({ event }: { event: { name: string } }) =>
        event.name === "OperationScheduled" ? [{ args: { operationId: "0xid", nonce: 1, schedule: eta, caller: ME, target: A(9), data: "0x01" } }] : [],
      readContract: async ({ functionName }: { functionName: string }) => (functionName === "hashOperation" ? "0xid" : functionName === "expiration" ? 604_800n : 0n),
    };
    const op = await lookupOperation(c as never, { accessManager: A(1), caller: ME, target: A(9), data: "0x01", nowSeconds: 2_000_000n });
    expect(op?.operation).toMatchObject({ operationId: "0xid", schedule: eta });
  });
  it("reads getSchedule directly first: a live operation is found even when its event is outside the window or logs fail", async () => {
    const c = {
      getBlockNumber: async () => 100n,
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
  it("returns null when nothing is scheduled or it was executed", async () => {
    const c = {
      getBlockNumber: async () => 100n,
      getLogs: async ({ event }: { event: { name: string } }) =>
        event.name === "OperationScheduled" ? [{ args: { operationId: "0xid", nonce: 1, schedule: 5n, caller: ME, target: A(9), data: "0x01" } }] : event.name === "OperationExecuted" ? [{ args: { operationId: "0xid", nonce: 1 } }] : [],
      readContract: async ({ functionName }: { functionName: string }) => (functionName === "hashOperation" ? "0xid" : functionName === "expiration" ? 604_800n : 0n),
    };
    expect(await lookupOperation(c as never, { accessManager: A(1), caller: ME, target: A(9), data: "0x01", nowSeconds: 2_000_000n })).toBeNull();
  });
});
