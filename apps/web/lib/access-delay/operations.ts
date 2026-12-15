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

export type PendingOperationsResult = {
  operations: PendingOperation[];
  /** An older log range could not be read: operations scheduled before it may be missing (use the manual lookup). */
  truncated: boolean;
  expiration: bigint;
};

/**
 * Pending operations = `OperationScheduled` logs over a bounded recent window (chunked, newest first), each confirmed live with
 * `getSchedule(hashOperation(...))`: executed or canceled ones read 0 and drop out.
 */
export async function loadPendingOperations(
  publicClient: PublicClient,
  input: { accessManager: Address; chunkSize?: bigint; maxChunks?: number; /** Known AccessManager deployment block: reaching it means the scan is complete. */ earliestBlock?: bigint },
): Promise<PendingOperationsResult> {
  const chunkSize = input.chunkSize ?? 10_000n;
  const maxChunks = input.maxChunks ?? 20;
  const latest = await publicClient.getBlockNumber();
  const seen = new Map<string, { caller: Address; target: Address; data: `0x${string}` }>();
  let truncated = false;
  let reachedStart = false;
  for (let i = 0; i < maxChunks; i++) {
    const toBlock = latest - BigInt(i) * chunkSize;
    if (toBlock < 0n) {
      reachedStart = true;
      break;
    }
    const floor = input.earliestBlock ?? 0n;
    const fromBlock = toBlock - chunkSize + 1n > floor ? toBlock - chunkSize + 1n : floor;
    try {
      const logs = await publicClient.getLogs({ address: input.accessManager, event: OPERATION_SCHEDULED, fromBlock, toBlock });
      for (const log of logs) {
        const { caller, target, data } = (log as unknown as { args: { caller: Address; target: Address; data: `0x${string}` } }).args;
        seen.set(`${caller}:${target}:${data}`.toLowerCase(), { caller, target, data });
      }
    } catch {
      truncated = true;
      break;
    }
    if (fromBlock <= (input.earliestBlock ?? 0n)) {
      reachedStart = true;
      break;
    }
  }
  // The window ended before the beginning of history: older scheduled operations may be hidden.
  if (!reachedStart) truncated = true;

  const read = <T,>(functionName: string, args?: readonly unknown[]) =>
    publicClient.readContract({ address: input.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName, ...(args ? { args } : {}) } as never) as Promise<T>;
  const expiration = BigInt(await read<bigint | number>("expiration"));
  const operations: PendingOperation[] = [];
  for (const op of seen.values()) {
    const operationId = await read<`0x${string}`>("hashOperation", [op.caller, op.target, op.data]);
    const schedule = BigInt(await read<bigint | number>("getSchedule", [operationId]));
    if (schedule > 0n) operations.push({ operationId, ...op, schedule });
  }
  operations.sort((a, b) => (a.schedule < b.schedule ? -1 : a.schedule > b.schedule ? 1 : 0));
  return { operations, truncated, expiration };
}
