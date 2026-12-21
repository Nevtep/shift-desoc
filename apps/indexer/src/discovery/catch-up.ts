import { decodeEventLog, getAddress, hexToBigInt, toHex, type Hex } from "viem";

import { deliverPastEvent, hasHandler } from "../ponder";
import { parseRpcTuning } from "../rpc/get-logs-range-limit";
import { abiOfContract } from "./abis";
import { contractModuleKeyAllowlists } from "./module-key-allowlists";
import { moduleKeys } from "./module-keys";

/**
 * Catch-up (SHI-359): what a module said before its registration counted. Ponder learns a contract at its registration,
 * so live indexing never receives its earlier logs, and a reindex receives some of them and ignores them (nobody had
 * registered the contract yet). Both read them here instead, from the block where the contract got its code up to the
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

/** More than this is not read: it leaves an alert instead (an old contract, or a busy one). */
export const catchUpLimits = () => ({
  maxBlocks: BigInt(positiveEnv("INDEXER_CATCH_UP_MAX_BLOCKS", 1_000_000)),
  maxLogs: positiveEnv("INDEXER_CATCH_UP_MAX_LOGS", 10_000),
});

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

/** The first block at which the contract has code, from the start block of the indexer. Undefined if it has none now. */
export const creationBlock = async (context: any, address: string, blockNumber: bigint): Promise<bigint | undefined> => {
  if (!(await hasCode(context, address, blockNumber))) return undefined;
  let low = catchUpFromBlock();
  if (low >= blockNumber) return blockNumber;
  if (await hasCode(context, address, low)) return low;
  let high = blockNumber; // code at `high`, none at `low`
  while (high - low > 1n) {
    const middle = (low + high) / 2n;
    if (await hasCode(context, address, middle)) high = middle;
    else low = middle;
  }
  return high;
};

const contractsOfKey = (moduleKey: string) =>
  Object.entries(contractModuleKeyAllowlists)
    .filter(([, keys]) => keys.includes(moduleKey))
    .map(([name]) => ({ name, abi: abiOfContract(name) }))
    .filter((contract) => contract.abi !== null);

/** The limit a node or src/rpc/get-logs-range-limit.ts gives: "Max range: N". */
const maxRangeOf = (error: unknown): number | undefined => {
  for (let cause: any = error; cause; cause = cause.cause) {
    const found = /Max range: (\d+)/.exec(`${cause.details ?? ""} ${cause.message ?? ""}`);
    if (found) return Number(found[1]);
  }
  return undefined;
};

/** The logs of a contract in parts no longer than the node allows. Any other failure is thrown, so Ponder asks again. */
const getLogs = async (context: any, address: string, fromBlock: bigint, toBlock: bigint, maxLogs: number) => {
  let span = BigInt(Math.max(parseRpcTuning(process.env).maxBlockRange - 1, 0));
  const logs: any[] = [];
  for (let from = fromBlock; from <= toBlock; ) {
    const to = from + span > toBlock ? toBlock : from + span;
    let part: any[];
    try {
      part = ((await context.client.request({
        method: "eth_getLogs",
        params: [{ address: getAddress(address), fromBlock: toHex(from), toBlock: toHex(to) }],
      })) ?? []) as any[];
    } catch (error) {
      const max = maxRangeOf(error);
      if (max === undefined || BigInt(max - 1) >= span || max < 1) throw error;
      span = BigInt(max - 1);
      continue;
    }
    logs.push(...part);
    if (logs.length > maxLogs) return null;
    from = to + 1n;
  }
  return logs;
};

export type PastEvent = { name: string; event: any };
export type PastEvents = { past: PastEvent[] } | { skipped: string };

/**
 * The logs of `address` from `fromBlock` up to (not including) the log at `toBlock`/`toLogIndex`, as Ponder gives them
 * to the handlers of `moduleKey`. All the reads happen here, before the registration writes anything.
 */
export const readPastEvents = async (
  context: any,
  input: { address: string; moduleKey: string; fromBlock: bigint; toBlock: bigint; toLogIndex: number }
): Promise<PastEvents> => {
  if (WITHOUT_CATCH_UP.has(input.moduleKey)) return { past: [] };
  const contracts = contractsOfKey(input.moduleKey);
  if (contracts.length === 0) return { past: [] };
  const { maxBlocks, maxLogs } = catchUpLimits();
  if (input.toBlock - input.fromBlock > maxBlocks) return { skipped: `catch-up skipped: more than ${maxBlocks} blocks` };
  const logs = await getLogs(context, input.address, input.fromBlock, input.toBlock, maxLogs);
  if (logs === null) return { skipped: `catch-up skipped: more than ${maxLogs} logs` };
  const before = logs
    .map((log) => ({ ...log, number: hexToBigInt(log.blockNumber as Hex), index: Number(log.logIndex) }))
    .filter((log) => log.number < input.toBlock || log.index < input.toLogIndex)
    .sort((a, b) => (a.number === b.number ? a.index - b.index : a.number < b.number ? -1 : 1));

  // One request for each block with logs: its time, and the sender of each transaction
  const blocks = new Map<bigint, { timestamp: bigint; hash: string; senders: Map<string, string> }>();
  const past: PastEvent[] = [];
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
        const block = await context.client.request({ method: "eth_getBlockByNumber", params: [toHex(log.number), true] });
        if (!block) throw new Error(`The node gave no block ${log.number}`);
        const senders = new Map<string, string>((block.transactions ?? []).map((tx: any) => [String(tx.hash).toLowerCase(), String(tx.from ?? "")]));
        blocks.set(log.number, { timestamp: hexToBigInt(block.timestamp), hash: block.hash, senders });
      }
      const block = blocks.get(log.number)!;
      const hash = String(log.transactionHash).toLowerCase();
      past.push({
        name: `${name}:${decoded.eventName}`,
        event: {
          name: decoded.eventName,
          args: decoded.args,
          log: { id: `${log.blockHash}-${toHex(log.index)}`, address: log.address, logIndex: log.index, data: log.data, topics: log.topics, blockHash: log.blockHash, blockNumber: log.number, transactionHash: hash },
          block: { number: log.number, timestamp: block.timestamp, hash: block.hash },
          transaction: { hash, from: block.senders.get(hash) ?? "" },
        },
      });
    }
  }
  return { past };
};

/** Reads made by a handler of a past log are made at its own block, as Ponder does. */
const clientAt = (client: any, blockNumber: bigint) =>
  Object.assign(Object.create(client), Object.fromEntries(
    ["readContract", "getCode", "getStorageAt", "getBalance", "multicall"]
      .filter((action) => typeof client[action] === "function")
      .map((action) => [action, (args: any = {}) => client[action]({ ...args, ...(args.blockNumber == null && args.cache == null ? { blockNumber } : {}) })])
  ));

/** Gives the past logs to their handlers, one event each, in order. */
export const deliverPastEvents = async (context: any, past: PastEvent[]) => {
  for (const { name, event } of past) {
    await deliverPastEvent(name, event, { ...context, client: context.client && clientAt(context.client, event.block.number) });
  }
};
