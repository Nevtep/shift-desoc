import { isAddress, parseAbiItem, type PublicClient } from "viem";

import { SHIFT_ACCESS_MANAGER_ABI } from "../deploy/compiled-abis";

/**
 * SHI-305: AccessManager delayed operations. `schedule(target, data, when)` stores `getSchedule(hashOperation(caller, target, data))`;
 * `execute` (by the same caller) runs it once `now >= schedule` and before `schedule + expiration()`; `cancel` clears it.
 */

type Address = `0x${string}`;

export type OperationStatus = "none" | "waiting" | "ready" | "expired";
export type NotExecutableReason = "notReady" | "notCaller" | "expired";

export type OperationClassification = {
  status: OperationStatus;
  canExecute: boolean;
  reason?: NotExecutableReason;
  /** Seconds until the ETA while waiting. */
  secondsLeft?: bigint;
};

export function classifyOperation(input: {
  schedule: bigint;
  now: bigint;
  expiration: bigint;
  caller: string;
  wallet?: string;
}): OperationClassification {
  const { schedule, now, expiration } = input;
  if (schedule === 0n) return { status: "none", canExecute: false };
  if (now < schedule) return { status: "waiting", canExecute: false, reason: "notReady", secondsLeft: schedule - now };
  if (now > schedule + expiration) return { status: "expired", canExecute: false, reason: "expired" };
  const isCaller = Boolean(input.wallet) && input.wallet!.toLowerCase() === input.caller.toLowerCase();
  return isCaller ? { status: "ready", canExecute: true } : { status: "ready", canExecute: false, reason: "notCaller" };
}

export type ScheduleInputResult =
  | { ok: true; target: Address; data: `0x${string}`; when: number }
  | { ok: false; reason: "invalidTarget" | "invalidData" | "invalidWhen" };

/** `when` empty means `0`: the AccessManager schedules at the earliest allowed time. */
export function parseScheduleInput(input: { target: string; data: string; when: string }): ScheduleInputResult {
  const target = input.target.trim();
  if (!isAddress(target, { strict: false })) return { ok: false, reason: "invalidTarget" };
  const data = input.data.trim();
  if (!/^0x([0-9a-fA-F]{2})+$/.test(data)) return { ok: false, reason: "invalidData" };
  let when = 0;
  if (input.when.trim()) {
    const ms = Date.parse(input.when.trim());
    if (!Number.isFinite(ms) || ms <= 0) return { ok: false, reason: "invalidWhen" };
    when = Math.floor(ms / 1000);
  }
  return { ok: true, target: target as Address, data: data as `0x${string}`, when };
}

export type PendingOperation = {
  operationId: `0x${string}`;
  caller: Address;
  target: Address;
  data: `0x${string}`;
  /** Live `getSchedule` value (unix seconds). */
  schedule: bigint;
};

const OPERATION_SCHEDULED = parseAbiItem(
  "event OperationScheduled(bytes32 indexed operationId, uint32 indexed nonce, uint48 schedule, address caller, address target, bytes data)",
);
const OPERATION_EXECUTED = parseAbiItem("event OperationExecuted(bytes32 indexed operationId, uint32 indexed nonce)");
const OPERATION_CANCELED = parseAbiItem("event OperationCanceled(bytes32 indexed operationId, uint32 indexed nonce)");

export type PendingOperationsResult = {
  operations: PendingOperation[];
  /** An older log range could not be read (or the window ended before block 0): older operations may be missing. */
  truncated: boolean;
  expiration: bigint;
};

type ScanOptions = { accessManager: Address; chunkSize?: bigint; maxChunks?: number; earliestBlock?: bigint; nowSeconds?: bigint };
type ScheduledEntry = { operationId: string; nonce: bigint; schedule: bigint; caller: Address; target: Address; data: `0x${string}` };

/** Scans the three operation events over a bounded recent window (chunked, newest first). */
async function scanEvents(publicClient: PublicClient, input: ScanOptions & { operationId?: `0x${string}` }) {
  const chunkSize = input.chunkSize ?? 10_000n;
  const maxChunks = input.maxChunks ?? 20;
  const floor = input.earliestBlock ?? 0n;
  const latest = await publicClient.getBlockNumber();
  const scheduled: ScheduledEntry[] = [];
  const closed = new Set<string>();
  let truncated = false;
  let reachedStart = false;
  const filter = input.operationId ? { args: { operationId: input.operationId } } : {};
  for (let i = 0; i < maxChunks; i++) {
    const toBlock = latest - BigInt(i) * chunkSize;
    if (toBlock < 0n) {
      reachedStart = true;
      break;
    }
    const fromBlock = toBlock - chunkSize + 1n > floor ? toBlock - chunkSize + 1n : floor;
    try {
      const get = (event: unknown) => publicClient.getLogs({ address: input.accessManager, event, fromBlock, toBlock, ...filter } as never) as Promise<unknown[]>;
      const [sched, executed, canceled] = await Promise.all([get(OPERATION_SCHEDULED), get(OPERATION_EXECUTED), get(OPERATION_CANCELED)]);
      for (const log of sched) {
        const a = (log as { args: ScheduledEntry }).args;
        scheduled.push({ operationId: String(a.operationId), nonce: BigInt(a.nonce), schedule: BigInt(a.schedule), caller: a.caller, target: a.target, data: a.data });
      }
      for (const log of [...executed, ...canceled]) {
        const a = (log as { args: { operationId: string; nonce: bigint | number } }).args;
        closed.add(`${String(a.operationId).toLowerCase()}:${BigInt(a.nonce)}`);
      }
    } catch {
      truncated = true;
      break;
    }
    if (fromBlock <= floor) {
      reachedStart = true;
      break;
    }
  }
  // The window ended before the beginning of history: older scheduled operations may be hidden.
  if (!reachedStart) truncated = true;
  return { scheduled, closed, truncated };
}

/**
 * getSchedule returns 0 for an expired operation, so liveness cannot come from it alone: an operation is pending when its latest
 * scheduled nonce was neither executed nor canceled. An expired one keeps its logged ETA and stays visible (Expired / Cancel).
 */
async function reconcile(
  publicClient: PublicClient,
  accessManager: Address,
  scan: { scheduled: ScheduledEntry[]; closed: Set<string> },
  nowSeconds: bigint,
): Promise<{ operations: PendingOperation[]; expiration: bigint }> {
  const read = <T,>(functionName: string, args?: readonly unknown[]) =>
    publicClient.readContract({ address: accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName, ...(args ? { args } : {}) } as never) as Promise<T>;
  const expiration = BigInt(await read<bigint | number>("expiration"));
  const latest = new Map<string, ScheduledEntry>();
  for (const entry of scan.scheduled) {
    const key = `${entry.caller}:${entry.target}:${entry.data}`.toLowerCase();
    const prev = latest.get(key);
    if (!prev || entry.nonce > prev.nonce) latest.set(key, entry);
  }
  const operations: PendingOperation[] = [];
  for (const entry of latest.values()) {
    if (scan.closed.has(`${entry.operationId.toLowerCase()}:${entry.nonce}`)) continue;
    const operationId = await read<`0x${string}`>("hashOperation", [entry.caller, entry.target, entry.data]);
    const live = BigInt(await read<bigint | number>("getSchedule", [operationId]));
    // live 0 and still inside its window means a close event we did not see: not pending.
    if (live === 0n && nowSeconds <= entry.schedule + expiration) continue;
    operations.push({ operationId, caller: entry.caller, target: entry.target, data: entry.data, schedule: live > 0n ? live : entry.schedule });
  }
  operations.sort((a, b) => (a.schedule < b.schedule ? -1 : a.schedule > b.schedule ? 1 : 0));
  return { operations, expiration };
}

const nowOf = (input: { nowSeconds?: bigint }) => input.nowSeconds ?? BigInt(Math.floor(Date.now() / 1000));

export async function loadPendingOperations(publicClient: PublicClient, input: ScanOptions): Promise<PendingOperationsResult> {
  const scan = await scanEvents(publicClient, input);
  const { operations, expiration } = await reconcile(publicClient, input.accessManager, scan, nowOf(input));
  return { operations, truncated: scan.truncated, expiration };
}

/** Manual lookup of one operation by (caller, target, data), reconciled with its events like the list (expired ones included). */
export async function lookupOperation(
  publicClient: PublicClient,
  input: ScanOptions & { caller: Address; target: Address; data: `0x${string}` },
): Promise<{ operation: PendingOperation; expiration: bigint; truncated: boolean } | null> {
  const operationId = (await publicClient.readContract({
    address: input.accessManager,
    abi: SHIFT_ACCESS_MANAGER_ABI,
    functionName: "hashOperation",
    args: [input.caller, input.target, input.data],
  } as never)) as `0x${string}`;
  // A live schedule needs no events: read it directly first (the scheduling event may be outside the bounded log window).
  const live = BigInt(
    (await publicClient.readContract({ address: input.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "getSchedule", args: [operationId] } as never)) as bigint | number,
  );
  if (live > 0n) {
    const expiration = BigInt(
      (await publicClient.readContract({ address: input.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "expiration" } as never)) as bigint | number,
    );
    return { operation: { operationId, caller: input.caller, target: input.target, data: input.data, schedule: live }, expiration, truncated: false };
  }
  // Zero: executed, canceled, never scheduled, or expired: only the events can tell (expired ones stay cancelable).
  const scan = await scanEvents(publicClient, { ...input, operationId });
  const { operations, expiration } = await reconcile(publicClient, input.accessManager, scan, nowOf(input));
  const operation = operations.find((o) => o.operationId.toLowerCase() === operationId.toLowerCase());
  return operation ? { operation, expiration, truncated: scan.truncated } : null;
}
