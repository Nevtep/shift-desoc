import { describe, expect, it, vi } from "vitest";

import {
  classifyOperation,
  loadPendingOperations,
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

  function client(logs: ReturnType<typeof ev>[], live: Record<string, bigint>, opts: { failFrom?: bigint } = {}) {
    return {
      getBlockNumber: vi.fn(async () => 100_000n),
      getLogs: vi.fn(async ({ fromBlock }: { fromBlock: bigint }) => {
        if (opts.failFrom !== undefined && fromBlock < opts.failFrom) throw new Error("range too large");
        return logs;
      }),
      readContract: vi.fn(async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
        if (functionName === "hashOperation") return `0xid-${String(args[2])}`;
        if (functionName === "getSchedule") return live[String(args[0])] ?? 0n;
        if (functionName === "expiration") return 604_800n;
        throw new Error("unexpected");
      }),
    };
  }

  it("lists only operations that are still scheduled on chain, with live ETA", async () => {
    const c = client(
      [ev("0xa", ME, A(9), "0x01", 500n), ev("0xb", ME, A(9), "0x02", 600n)],
      { "0xid-0x01": 700n }, // 0x02 was executed or canceled: live schedule is 0
    );
    const result = await loadPendingOperations(c as never, { accessManager: A(1) });
    expect(result.operations.map((o: PendingOperation) => o.data)).toEqual(["0x01"]);
    expect(result.operations[0]).toMatchObject({ caller: ME, target: A(9), schedule: 700n, operationId: "0xid-0x01" });
    expect(result.truncated).toBe(false);
  });

  it("keeps one entry per operation id (a rescheduled operation shares its id)", async () => {
    const c = client([ev("0xa", ME, A(9), "0x01", 500n, 1), ev("0xa", ME, A(9), "0x01", 800n, 2)], { "0xid-0x01": 800n });
    const result = await loadPendingOperations(c as never, { accessManager: A(1) });
    expect(result.operations).toHaveLength(1);
  });

  it("marks the result truncated when an older log chunk cannot be read, keeping what it got", async () => {
    const c = client([ev("0xa", ME, A(9), "0x01", 500n)], { "0xid-0x01": 700n }, { failFrom: 50_000n });
    const result = await loadPendingOperations(c as never, { accessManager: A(1), chunkSize: 10_000n, maxChunks: 10 });
    expect(result.truncated).toBe(true);
    expect(result.operations).toHaveLength(1);
  });

  it("is truncated when the window ends before block 0 (older operations may be hidden)", async () => {
    const c = client([ev("0xa", ME, A(9), "0x01", 500n)], { "0xid-0x01": 700n });
    const result = await loadPendingOperations(c as never, { accessManager: A(1), chunkSize: 10_000n, maxChunks: 5 });
    expect(result.truncated).toBe(true);
  });

  it("is complete when it reaches the known earliest block (deployment block)", async () => {
    const c = client([ev("0xa", ME, A(9), "0x01", 500n)], { "0xid-0x01": 700n });
    const result = await loadPendingOperations(c as never, { accessManager: A(1), chunkSize: 10_000n, maxChunks: 5, earliestBlock: 60_000n });
    expect(result.truncated).toBe(false);
  });
});
