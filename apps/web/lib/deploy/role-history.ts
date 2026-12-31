import { getContractAddress, isAddressEqual, parseEventLogs, type Abi, type Address, type Hash, type PublicClient } from "viem";

import { BOOTSTRAP_COORDINATOR_ABI, SHIFT_ACCESS_MANAGER_ABI, SHIFT_TIMELOCK_ABI } from "./compiled-abis";
import { eventsFailure, sourceOf, steadyClient, steadyRead } from "./steady-client";

/** Blocks per query, from the limits that public nodes use. A refused size goes down to the next one. */
const PART_SIZES = [1_000_000n, 100_000n, 50_000n, 10_000n, 5_000n, 2_000n, 1_000n, 500n, 200n, 100n, 10n, 1n];
/** After a query without an answer: a long range can be too much work for the node. */
const SIZE_AFTER_TIMEOUT = 10_000n;
const PARTS_AT_ONCE = 8;
/** A read that needs more than this is announced as too long. It goes on while the node answers. */
const LONG_READ_MINUTES = 10;
/** The pace assumed until the real one is measured: about 20 queries per second, what a public node serves. */
const ASSUMED_MS_PER_QUERY = 50;
/** Queries to measure before the estimate uses their real pace. */
const MEASURED_PARTS = 40;
/** Read again the next time: the last blocks can still change. */
const OVERLAP = 1_000n;
/** The block of creation is looked for with this precision. */
const CREATION_PRECISION = 1_000n;
/** A node that served no part for this long is given up. */
const SILENCE_MS = 30_000;

const ADMIN_ROLE = "0";
const TIMELOCK_ADMIN_ROLE = `0x${"0".repeat(64)}`;

const grantEvents = (abi: Abi) => abi.filter((item) => item.type === "event" && item.name === "RoleGranted");
const ROLE_GRANTED: Abi = [...grantEvents(SHIFT_ACCESS_MANAGER_ABI), ...grantEvents(SHIFT_TIMELOCK_ABI)];

export type RoleGrants = {
  /** Every account that the role was ever granted to, as far as the node served it. */
  accounts: (role: bigint | string) => string[];
  /** Why some grants could not be read. Absent when all of them were. */
  gap?: string;
};

/** The text for a `gap`, in a warning or in what stops a handoff. */
export const unreadHistory = (gap: string) => `the history of role grants could not be read (${gap}), try again or use another RPC`;

type Range = readonly [from: bigint, to: bigint];
type Parts = {
  pending: Range[];
  /** Index in PART_SIZES, once the node served a part of that size. */
  size?: number;
  /** Blocks from the first one to the last one read. */
  total: bigint;
};
type GrantLog = { args: { role?: string; roleId?: bigint; account: string }; blockNumber: bigint; logIndex: number; transactionHash: Hash };
type Progress = Parts & {
  grants: Map<string, { role: string; account: string }>;
  /** The oldest grant of ADMIN_ROLE that the node served. */
  firstAdmin?: GrantLog;
  /** That grant was proved to be the one of the constructor. */
  proved?: boolean;
  /** The first block was found through the old state of the node. */
  fromOldState?: boolean;
  readTo?: bigint;
  last: Promise<unknown>;
};

/** What was read through each client, so the next read asks only for what is missing. */
const reads = new WeakMap<object, Map<string, Progress>>();

export type RoleHistoryProgress = { percent: number; minutesLeft: number; blocksPerQuery: number; slow: boolean };
let current: RoleHistoryProgress | undefined;
const listeners = new Set<() => void>();
const tell = (value: RoleHistoryProgress | undefined) => {
  if (value?.percent === current?.percent && value?.minutesLeft === current?.minutesLeft && value?.slow === current?.slow) return;
  current = value;
  listeners.forEach((listener) => listener());
};
/** How much of a long read is done and how long the rest will take; undefined while there is none. */
export const roleHistoryProgress = {
  get: () => current,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

/** Why some events were not read. */
export class Gap extends Error {}
const NO_ANSWER = "the node did not answer the queries of events";
const CREATION_RECEIPT = "receipt of the transaction that created the AccessManager";
const isBusy = (error: unknown) => eventsFailure(error) === "busy";
const isOlder = (log: GrantLog, than?: GrantLog) =>
  !than || log.blockNumber < than.blockNumber || (log.blockNumber === than.blockNumber && log.logIndex < than.logIndex);
const length = ([from, to]: Range) => to - from + 1n;

/** A block shortly before the AccessManager had code. The steps grow backwards: most communities are recent. */
async function findCreation(client: PublicClient, accessManager: Address, head: bigint): Promise<bigint> {
  const hasCode = async (blockNumber: bigint) => {
    try {
      const code = await steadyRead(client, (source) => source.getBytecode({ address: accessManager, blockNumber }), isBusy);
      return Boolean(code) && code !== "0x";
    } catch (error) {
      throw new Gap(
        eventsFailure(error) === "refused"
          ? "the node does not keep the old state that tells when the AccessManager was created"
          : "the node did not answer when the AccessManager was created",
      );
    }
  };
  let before = -1n;
  let after = head;
  for (let step = CREATION_PRECISION * 10n; head - step >= 0n; step *= 4n) {
    if (!(await hasCode(head - step))) {
      before = head - step;
      break;
    }
    after = head - step;
  }
  while (after - before > CREATION_PRECISION) {
    const middle = (before + after) / 2n;
    if (await hasCode(middle)) after = middle;
    else before = middle;
  }
  return before + 1n;
}

/**
 * Reads every pending block, newest first, in parts of the size that the node serves. Throws a `Gap` when some were not
 * read. With `maxMinutes`, for a search that is not kept or announced, it gives up as soon as it would take longer.
 */
export async function readParts(
  progress: Parts,
  query: (range: Range, repeats: (error: unknown) => boolean) => Promise<void>,
  { maxMinutes }: { maxMinutes?: number } = {},
): Promise<void> {
  const { pending } = progress;
  let left = pending.reduce((sum, range) => sum + length(range), 0n);
  let size = progress.size ?? 0;
  let parts = 0;
  let measuredFrom = Date.now();
  let slow = false;
  let assumed = ASSUMED_MS_PER_QUERY;
  let gap: Gap | undefined;
  let lastAnswer = Date.now();

  const percent = () => Number(((progress.total - left) * 100n) / progress.total);
  /** The first query only gives its own time: a limit of requests shows up later. */
  const announce = (firstTook?: number) => {
    const queries = Number(left / PART_SIZES[size]);
    if (firstTook === undefined) parts++;
    else {
      measuredFrom = Date.now();
      // A search does not give up for one slow answer, only for the measured pace
      if (maxMinutes === undefined) assumed = Math.max(assumed, firstTook / PARTS_AT_ONCE);
    }
    const each = parts >= MEASURED_PARTS ? (Date.now() - measuredFrom) / parts : assumed;
    const minutesLeft = Math.ceil((queries * each) / 60_000);
    if (maxMinutes !== undefined) {
      if (minutesLeft > maxMinutes) {
        gap ??= new Gap(`the search would take about ${minutesLeft} minutes at the pace of the node, which serves ${PART_SIZES[size]} blocks per query`);
      }
      return;
    }
    slow ||= minutesLeft > LONG_READ_MINUTES;
    tell({ percent: Math.max(0, percent()), minutesLeft, blocksPerQuery: Number(PART_SIZES[size]), slow });
  };

  const work = async (stop: () => boolean) => {
    while (!gap && !stop()) {
      const range = pending.pop();
      if (!range) return;
      const [from, to] = range;
      const first = to - from >= PART_SIZES[size] ? to - PART_SIZES[size] + 1n : from;
      if (first > from) pending.push([from, first - 1n]);
      const part: Range = [first, to];
      // A size that was served before is not refused for its length: the node is only busy
      const served = progress.size === size;
      const asked = Date.now();
      try {
        await query(part, (error) => served || isBusy(error));
        const first = progress.size === undefined;
        progress.size = Math.max(size, progress.size ?? 0);
        left -= length(part);
        announce(first ? Date.now() - asked : undefined);
        lastAnswer = Date.now();
      } catch (error) {
        pending.push(part);
        const failure = eventsFailure(error);
        // The node still answered other parts: this one waits for its turn again
        if (failure !== "refused" && progress.size !== undefined && Date.now() - lastAnswer < SILENCE_MS) continue;
        if (failure === "busy" || (failure === "timeout" && (served || Date.now() - lastAnswer >= SILENCE_MS))) {
          gap ??= new Gap(NO_ANSWER);
          return;
        }
        const limit = failure === "timeout" && length(part) > SIZE_AFTER_TIMEOUT ? SIZE_AFTER_TIMEOUT + 1n : length(part);
        const smaller = PART_SIZES.findIndex((candidate) => candidate < limit);
        if (smaller < 0) {
          gap ??= new Gap(failure === "timeout" ? NO_ANSWER : "the node refused even the shortest query of events");
          return;
        }
        size = Math.max(size, smaller);
      }
    }
  };
  // One query at a time until the node serves one: that is the size for the rest
  await work(() => progress.size !== undefined);
  await Promise.all(Array.from({ length: PARTS_AT_ONCE }, () => work(() => false)));
  if (gap) throw progress.size === undefined || maxMinutes !== undefined ? gap : new Gap(`${gap.message}; the ${percent()} % already read is kept for the next try`);
}

/**
 * SHI-348: every grant in the RoleGranted events of the AccessManager and the timelock: in one query, or in parts from the
 * creation of the AccessManager when the node limits the range. A wallet missing here could keep its power unseen, so
 * `gap` says when some grants were not read; nothing irreversible may go on then.
 */
export async function readRoleGrants(
  source: PublicClient,
  o: {
    accessManager: Address;
    timelock?: Address;
    /** The block where the AccessManager was deployed, when the caller can prove it. */
    createdAt?: () => Promise<bigint | undefined>;
    /** False to ask only once for the whole history. */
    parts?: boolean;
  },
): Promise<RoleGrants> {
  const client = steadyClient(source);
  const ofClient = reads.get(sourceOf(client)) ?? new Map<string, Progress>();
  reads.set(sourceOf(client), ofClient);
  const key = `${o.accessManager}:${o.timelock ?? ""}`.toLowerCase();
  const progress: Progress = ofClient.get(key) ?? { grants: new Map(), pending: [], total: 0n, last: Promise.resolve() };
  ofClient.set(key, progress);

  const query = async (fromBlock: bigint, toBlock: bigint | "latest", repeats: (error: unknown) => boolean) => {
    const logs = await steadyRead(
      client,
      (node) => node.getContractEvents({ address: o.timelock ? [o.accessManager, o.timelock] : o.accessManager, abi: ROLE_GRANTED, fromBlock, toBlock }),
      repeats,
    );
    for (const log of logs as unknown as GrantLog[]) {
      const role = String(log.args.role ?? log.args.roleId);
      if (role === ADMIN_ROLE && isOlder(log, progress.firstAdmin)) progress.firstAdmin = log;
      progress.grants.set(`${role}:${log.args.account}`.toLowerCase(), { role, account: log.args.account });
    }
  };

  const run = async () => {
    if (progress.readTo === undefined) {
      try {
        return await query(0n, "latest", isBusy);
      } catch {
        if (o.parts === false) throw new Gap("the node did not serve the whole history in one query");
      }
    }
    const head = await steadyRead(client, (node) => node.getBlockNumber({ cacheTime: 0 }), isBusy).catch(() => {
      throw new Gap(NO_ANSWER);
    });
    if (progress.readTo === undefined) {
      const known = await o.createdAt?.();
      progress.fromOldState = known === undefined;
      progress.pending.push([known ?? (await findCreation(client, o.accessManager, head)), head]);
    } else {
      const from = progress.readTo > OVERLAP ? progress.readTo - OVERLAP : 0n;
      if (head > from) progress.pending.push([from, head]);
    }
    progress.readTo = head;
    const toRead = progress.pending.reduce((sum, range) => sum + length(range), 0n);
    if (toRead > progress.total) progress.total = toRead;
    try {
      await readParts(progress, ([from, to], repeats) => query(from, to, repeats));
    } finally {
      tell(undefined);
    }
  };

  const accounts = (role: bigint | string) => [...progress.grants.values()].filter((grant) => grant.role === String(role)).map(({ account }) => account);

  /** Any contract can send the event, but only the one that created the AccessManager gives its address with a nonce. */
  const createdBy = async (creator: Address) => {
    const next = await steadyRead(client, (node) => node.getTransactionCount({ address: creator }), isBusy).catch(() => {
      throw new Gap(NO_ANSWER);
    });
    for (let nonce = 1; nonce < next; nonce++) {
      if (isAddressEqual(getContractAddress({ from: creator, nonce: BigInt(nonce) }), o.accessManager)) return true;
    }
    return false;
  };

  /**
   * The constructors make the first grants: ADMIN_ROLE to the first admin, and the admin role of the timelock to itself.
   * Any later grant of the same roles proves nothing, so the one of the AccessManager must be in the transaction that
   * created it.
   */
  const proveTheStart = async (): Promise<void> => {
    if (progress.proved) return;
    const { firstAdmin } = progress;
    const timelockStarted = !o.timelock || accounts(TIMELOCK_ADMIN_ROLE).some((account) => isAddressEqual(account as Address, o.timelock!));
    if (firstAdmin && timelockStarted) {
      const receipt = await steadyRead(client, (node) => node.getTransactionReceipt({ hash: firstAdmin.transactionHash }), isBusy).catch((error) => {
        throw new Gap(eventsFailure(error) === "refused" ? `the node does not have the ${CREATION_RECEIPT}` : `the node did not answer about the ${CREATION_RECEIPT}`);
      });
      // Created by a wallet, or by the coordinator in a call of the wallet (SHI-443): it is the first admin and says so
      const announced = parseEventLogs({ abi: BOOTSTRAP_COORDINATOR_ABI, eventName: "CommunityPrepared", logs: receipt.logs ?? [] }).some(
        ({ address, args }) =>
          isAddressEqual((args as unknown as { accessManager: Address }).accessManager, o.accessManager) &&
          isAddressEqual(address, firstAdmin.args.account as Address),
      );
      if ((announced && (await createdBy(firstAdmin.args.account as Address))) || (receipt.contractAddress && isAddressEqual(receipt.contractAddress, o.accessManager))) {
        progress.proved = true;
        return;
      }
    }
    ofClient.delete(key);
    throw new Gap(progress.fromOldState ? "the node keeps no old state, or left out the first grants" : "the node left out the first grants");
  };

  let gap: string | undefined;
  // One read after the other: each takes parts from the same list
  const mine = progress.last.then(run).then(proveTheStart).catch((error) => {
    gap = error instanceof Gap ? error.message : NO_ANSWER;
  });
  progress.last = mine;
  await mine;

  return { accounts, ...(gap ? { gap } : {}) };
}
