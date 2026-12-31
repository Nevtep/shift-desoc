import { decodeEventLog, getAddress, hexToBigInt, toHex, type Hex } from "viem";

import { asSavedStep, deliverPastEvent, hasHandler } from "../ponder";
import { classifyGetLogsError } from "../rpc/get-logs-errors";
import { parseRpcTuning } from "../rpc/get-logs-range-limit";
import { abiOfContract } from "./abis";
import { contractModuleKeyAllowlists } from "./module-key-allowlists";
import { moduleKeys } from "./module-keys";
import { writeUnmappedEmitterTelemetry } from "./unmapped-emitter-telemetry";

/**
 * Catch-up (SHI-359): what a module said before its registration counted. Ponder learns a contract at its registration,
 * so live indexing never receives its earlier logs, and a reindex receives some of them and ignores them (nobody had
 * registered the contract yet). Both read them here instead, from a block before the contract got its code up to the
 * registration, and give them to the handlers of its role in order. So a reindex gives the same rows as live indexing.
 *
 * It runs only for a contract that proved its community and that no community registered before (src/discovery/
 * registration.ts). The Safe is left out: its registration reads its state.
 */
const WITHOUT_CATCH_UP = new Set<string>([moduleKeys.TREASURY_VAULT]);

const positiveEnv = (name: string, fallback: number) => {
  const raw = Number(process.env[name]);
  return Number.isSafeInteger(raw) && raw > 0 ? raw : fallback;
};

/**
 * A contract that got its code more than this many blocks before its registration is not read: it counts from its
 * registration and an alert says so. Three days of Base (a block every 0.2 s, config/networks.json): a deploy registers its modules minutes
 * after it deploys them, a wizard left open for a weekend still fits, and the catch-up of a contract costs at most
 * 1,296,000 / PONDER_RPC_MAX_BLOCK_RANGE requests (130 at 10,000, 2,880 at 450), so a decoy cannot make it unbounded.
 * Logs are not counted: a stranger who calls a module of a community to fill its past must not erase it.
 */
export const catchUpMaxBlocks = () => BigInt(positiveEnv("INDEXER_CATCH_UP_MAX_BLOCKS", 1_296_000));

export const catchUpFromBlock = (): bigint => BigInt(positiveEnv("COMMUNITY_REGISTRY_START_BLOCK", 0));

/** src/rpc/empty-answers.ts refuses an empty answer at a block where the registry has no code yet. */
const isBeforeTheRegistry = (error: unknown) => {
  for (let cause: any = error; cause; cause = cause.cause) {
    if (/does not have the code of the registry/.test(`${cause.details ?? ""} ${cause.message ?? ""}`)) return true;
  }
  return false;
};

const hasCode = async (context: any, address: string, blockNumber: bigint) => {
  try {
    const code = await context.client.getCode({ address: getAddress(address), blockNumber });
    return typeof code === "string" && code.length > 2;
  } catch (error) {
    // Before the registry existed no module of it had code: a start block before the registry is harmless
    if (isBeforeTheRegistry(error)) return false;
    throw error;
  }
};

/**
 * How far back the code of a contract is looked for first, and how much further each time. The wizard and the scripts
 * register the modules minutes after they deploy them, so the first look is nearly always enough (SHI-449).
 */
const FIRST_LOOK_BLOCKS = 1_000n;
const LOOK_FACTOR = 4n;
/** The most blocks read before the creation of an old contract: ranges without logs spend its `maxRequests` too. */
const MAX_EMPTY_BLOCKS = 16_000n;

/**
 * A block from which every log of the contract is read, for a contract registered at `blockNumber`: one at or before its
 * creation, but not the exact one. The exact block took about 17 reads in a row for each module, and a new community held
 * the indexer for minutes (SHI-449). It depends only on the chain and the settings of the indexer, so live indexing and a
 * reindex get the same one.
 *
 * `tooFar`: the contract got its code more than `catchUpMaxBlocks` before. Undefined if it has no code now.
 */
export const pastOf = async (context: any, address: string, blockNumber: bigint): Promise<{ fromBlock: bigint; tooFar: boolean } | undefined> => {
  if (!(await hasCode(context, address, blockNumber))) return undefined;
  const first = catchUpFromBlock();
  if (first >= blockNumber) return { fromBlock: blockNumber, tooFar: false };
  const pastLimit = blockNumber - catchUpMaxBlocks() - 1n; // code here: more than the limit of blocks before
  const last = pastLimit > first ? pastLimit : first;
  let withCode = blockNumber;
  for (let distance = FIRST_LOOK_BLOCKS; ; distance *= LOOK_FACTOR) {
    const look = blockNumber - distance > last ? blockNumber - distance : last;
    if (await hasCode(context, address, look)) {
      if (look === last) return { fromBlock: first, tooFar: look === pastLimit };
      withCode = look;
      continue;
    }
    let without = look;
    while (withCode - without > MAX_EMPTY_BLOCKS) {
      const middle = (without + withCode) / 2n;
      if (await hasCode(context, address, middle)) withCode = middle;
      else without = middle;
    }
    return { fromBlock: without + 1n, tooFar: false };
  }
};

const contractsOfKey = (moduleKey: string) =>
  Object.entries(contractModuleKeyAllowlists)
    .filter(([, keys]) => keys.includes(moduleKey))
    .map(([name]) => ({ name, abi: abiOfContract(name) }));

export type CatchUpPlan = {
  chainId: number;
  address: string;
  moduleKey: string;
  fromBlock: bigint;
  /** The registration: logs up to it, not including it. */
  toBlock: bigint;
  toLogIndex: number;
  txHash: string;
  timestamp: Date;
};

/**
 * What the catch-up of a contract may cost. `maxRequests` bounds one catch-up (eth_getLogs and eth_getBlockByNumber,
 * retries included): 5,000 reads the whole block limit at PONDER_RPC_MAX_BLOCK_RANGE 450 (2,880 eth_getLogs) and
 * about 2,000 blocks with logs, about 6 minutes at 15 requests a second. A request the node fails is asked again
 * `retries` times, waiting `retryMs`, then twice as long each time (at most 30 s), before the indexer stops.
 */
export const catchUpCosts = () => ({
  maxRequests: positiveEnv("INDEXER_CATCH_UP_MAX_REQUESTS", 5_000),
  retries: nonNegativeEnv("INDEXER_CATCH_UP_RETRIES", 5),
  retryMs: nonNegativeEnv("INDEXER_CATCH_UP_RETRY_MS", 1_000),
});

const nonNegativeEnv = (name: string, fallback: number) => {
  const raw = process.env[name];
  const value = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
};

const wait = (ms: number) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());

/** The limit a node or src/rpc/get-logs-range-limit.ts gives: "Max range: N". */
const maxRangeOf = (error: unknown): number | undefined => {
  for (let cause: any = error, depth = 0; cause && depth < 10; cause = cause.cause, depth++) {
    const found = /Max range: (\d+)/.exec(String(cause.details ?? ""));
    if (found) return Number(found[1]);
  }
  return undefined;
};

class OutOfRequests extends Error {}
const REFUSED = Symbol("refused");

/**
 * Reads the logs of the contract from `fromBlock` up to its registration and gives each to the handlers of its role, in
 * order (block, then log), as its own saved event. One range of eth_getLogs at a time: it is read, given and dropped
 * before the next one, so a contract with many logs never holds more than one range in memory.
 *
 * - A range the node refuses as too much (`limit`) is split in half down to one block. A block still refused is the
 *   only thing ever skipped, with an alert: the node will never give it.
 * - Any other failure (a node down, behind, rate limiting, failing, or one nothing explains) is asked again, then stops
 *   the indexer with an error that names the contract, the range and the kind of failure. Ponder reads the event again
 *   at its next start; a catch-up that keeps failing is a visible stall, for an operator to change the RPC, never a
 *   silent loss that would make live indexing and a reindex differ.
 * - Past `maxRequests` it stops, with what it gave, and an alert says so.
 *
 * A stop of the indexer reverts what this catch-up gave (Ponder goes back to its last checkpoint at the next start), so
 * a restart reads it again from the start: the cost of one is bounded by `maxRequests`.
 */
export const catchUpPast = async (context: any, plan: CatchUpPlan) => {
  const contracts = contractsOfKey(plan.moduleKey);
  if (contracts.length === 0) return;
  const { maxRequests, retries, retryMs } = catchUpCosts();
  let requests = 0;

  const ask = async (method: string, params: any[]): Promise<any> => {
    for (let attempt = 0; ; attempt++) {
      if (requests >= maxRequests) throw new OutOfRequests();
      requests += 1;
      try {
        return await context.client.request({ method, params });
      } catch (error) {
        const failure = classifyGetLogsError(error);
        if (failure === "limit") return { [REFUSED]: error };
        if (attempt < retries) {
          await wait(Math.min(retryMs * 2 ** attempt, 30_000));
          continue;
        }
        const [filter] = params;
        console.error("[indexer] catch-up stuck: the indexer stops and reads the registration again; if it keeps failing, change the RPC", {
          contract: plan.address,
          moduleKey: plan.moduleKey,
          method,
          fromBlock: String(method === "eth_getLogs" ? hexToBigInt(filter.fromBlock) : hexToBigInt(filter)),
          toBlock: String(method === "eth_getLogs" ? hexToBigInt(filter.toBlock) : hexToBigInt(filter)),
          failure,
          attempts: attempt + 1,
          reason: (error as Error)?.message,
        });
        throw error;
      }
    }
  };

  let span = BigInt(Math.max(parseRpcTuning(process.env).maxBlockRange - 1, 0));
  const skipped: bigint[] = [];
  let reached = plan.fromBlock - 1n; // the last block whose logs were given

  const give = async (logs: any[]) => {
    const before = logs
      .map((log) => ({ ...log, number: hexToBigInt(log.blockNumber as Hex), index: Number(log.logIndex) }))
      .filter((log) => log.number < plan.toBlock || log.index < plan.toLogIndex)
      .sort((a, b) => (a.number === b.number ? a.index - b.index : a.number < b.number ? -1 : 1));
    const blocks = new Map<bigint, { timestamp: bigint; hash: string; senders: Map<string, string> } | null>(); // this range only
    for (const log of before) {
      for (const { name, abi } of contracts) {
        let decoded: { eventName: string; args: unknown };
        try {
          decoded = decodeEventLog({ abi, data: log.data, topics: log.topics, strict: true }) as any;
        } catch {
          continue; // not an event of this contract
        }
        if (!hasHandler(`${name}:${decoded.eventName}`)) continue;
        if (!blocks.has(log.number)) {
          // Its time and the sender of each of its transactions, in one request
          const block = await ask("eth_getBlockByNumber", [toHex(log.number), true]);
          if (block && REFUSED in block) {
            blocks.set(log.number, null);
          } else {
            if (!block) throw new Error(`The node gave no block ${log.number}`);
            const senders = new Map<string, string>((block.transactions ?? []).map((tx: any) => [String(tx.hash).toLowerCase(), String(tx.from ?? "")]));
            blocks.set(log.number, { timestamp: hexToBigInt(block.timestamp), hash: block.hash, senders });
          }
        }
        const block = blocks.get(log.number);
        if (!block) {
          if (!skipped.includes(log.number)) skipped.push(log.number);
          continue;
        }
        const hash = String(log.transactionHash).toLowerCase();
        const event = {
          name: decoded.eventName,
          args: decoded.args,
          log: { id: `${log.blockHash}-${toHex(log.index)}`, address: log.address, logIndex: log.index, data: log.data, topics: log.topics, blockHash: log.blockHash, blockNumber: log.number, transactionHash: hash },
          block: { number: log.number, timestamp: block.timestamp, hash: block.hash },
          transaction: { hash, from: block.senders.get(hash) ?? "" },
        };
        await deliverPastEvent(`${name}:${decoded.eventName}`, event, { ...context, client: context.client && clientAt(context.client, log.number) });
      }
    }
  };

  const read = async (from: bigint, to: bigint): Promise<void> => {
    const logs = await ask("eth_getLogs", [{ address: getAddress(plan.address), fromBlock: toHex(from), toBlock: toHex(to) }]);
    if (logs && REFUSED in logs) {
      const max = maxRangeOf(logs[REFUSED]);
      if (max !== undefined && max >= 1 && BigInt(max - 1) < span) span = BigInt(max - 1); // later ranges too
      if (from === to) {
        skipped.push(from);
      } else {
        const middle = (from + to) / 2n;
        await read(from, middle);
        await read(middle + 1n, to);
      }
    } else {
      await give((logs ?? []) as any[]);
    }
    reached = to;
  };

  let stopped = false;
  try {
    for (let from = plan.fromBlock; from <= plan.toBlock; from = reached + 1n) {
      await read(from, from + span > plan.toBlock ? plan.toBlock : from + span);
    }
  } catch (error) {
    if (!(error instanceof OutOfRequests)) throw error;
    stopped = true;
  }

  const problems = [
    ...(skipped.length > 0 ? [`the node refuses the logs of block ${skipped.slice(0, 10).join(", ")}${skipped.length > 10 ? ` and ${skipped.length - 10} more` : ""}`] : []),
    ...(stopped ? [`stopped after ${maxRequests} requests, at block ${reached}`] : []),
  ];
  if (problems.length === 0) return;
  await asSavedStep("CommunityRegistry:ModuleAddressUpdated", context, (inner) =>
    writeUnmappedEmitterTelemetry({
      db: inner.db,
      chainId: plan.chainId,
      emitterAddress: plan.address,
      moduleKeyHint: plan.moduleKey,
      eventName: `catch-up incomplete: ${problems.join("; ")}`,
      blockNumber: plan.toBlock,
      txHash: plan.txHash,
      logIndex: plan.toLogIndex,
      timestamp: plan.timestamp,
    })
  );
};

export const hasCatchUp = (moduleKey: string) => !WITHOUT_CATCH_UP.has(moduleKey);

/** Reads made by a handler of a past log are made at its own block, as Ponder does. */
const clientAt = (client: any, blockNumber: bigint) =>
  Object.assign(Object.create(client), Object.fromEntries(
    ["readContract", "getCode", "getStorageAt", "getBalance", "multicall"]
      .filter((action) => typeof client[action] === "function")
      .map((action) => [action, (args: any = {}) => client[action]({ ...args, ...(args.blockNumber == null && args.cache == null ? { blockNumber } : {}) })])
  ));
