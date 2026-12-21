import { decodeEventLog, getAddress, hexToBigInt, toHex, type Hex } from "viem";

import { deliverPastEvent, hasHandler } from "../ponder";
import { abiOfContract } from "./abis";
import { contractModuleKeyAllowlists } from "./module-key-allowlists";
import { moduleKeys } from "./module-keys";

/**
 * Catch-up (SHI-359): what a module said before its registration counted. Ponder learns a contract at its registration,
 * so live indexing never receives its earlier logs, and a reindex receives some of them and ignores them (nobody had
 * registered the contract yet). Both read them here instead, from the block where the contract got its code up to the
 * registration, and give them to the handlers of its role in order. So a reindex gives the same rows as live indexing.
 *
 * The Safe is left out: its registration reads its state. The ParamController too: it is shared, and its events are
 * already checked on their own.
 */
const WITHOUT_CATCH_UP = new Set<string>([moduleKeys.TREASURY_VAULT, moduleKeys.PARAM_CONTROLLER]);

export const catchUpFromBlock = (): bigint => {
  const raw = Number(process.env.COMMUNITY_REGISTRY_START_BLOCK ?? 0);
  return Number.isSafeInteger(raw) && raw > 0 ? BigInt(raw) : 0n;
};

const hasCode = async (context: any, address: string, blockNumber: bigint) => {
  const code = await context.client.getCode({ address: getAddress(address), blockNumber });
  return typeof code === "string" && code.length > 2;
};

/** The first block at which the contract has code, from the start block of the indexer. Undefined if it has none now. */
export const creationBlock = async (context: any, address: string, blockNumber: bigint): Promise<bigint | undefined> => {
  if (!(await hasCode(context, address, blockNumber))) return undefined;
  let low = catchUpFromBlock();
  if (low >= blockNumber || (await hasCode(context, address, low))) return low < blockNumber ? low : blockNumber;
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

export type PastEvent = { name: string; event: any };

/**
 * The logs of `address` from `fromBlock` up to (not including) the log at `toBlock`/`toLogIndex`, as Ponder gives them
 * to the handlers of `moduleKey`. All the reads happen here, before the registration writes anything.
 */
export const readPastEvents = async (
  context: any,
  input: { address: string; moduleKey: string; fromBlock: bigint; toBlock: bigint; toLogIndex: number }
): Promise<PastEvent[]> => {
  if (WITHOUT_CATCH_UP.has(input.moduleKey)) return [];
  const contracts = contractsOfKey(input.moduleKey);
  if (contracts.length === 0) return [];
  const logs = ((await context.client.request({
    method: "eth_getLogs",
    params: [{ address: getAddress(input.address), fromBlock: toHex(input.fromBlock), toBlock: toHex(input.toBlock) }],
  })) ?? []) as any[];
  const before = logs
    .map((log) => ({ ...log, number: hexToBigInt(log.blockNumber as Hex), index: Number(log.logIndex) }))
    .filter((log) => log.number < input.toBlock || log.index < input.toLogIndex)
    .sort((a, b) => (a.number === b.number ? a.index - b.index : a.number < b.number ? -1 : 1));

  const blocks = new Map<bigint, any>();
  const senders = new Map<string, string>();
  const past: PastEvent[] = [];
  for (const log of before) {
    for (const { name, abi } of contracts) {
      let decoded: { eventName: string; args: unknown };
      try {
        decoded = decodeEventLog({ abi: abi!, data: log.data, topics: log.topics, strict: true }) as any;
      } catch {
        continue; // not an event of this contract
      }
      if (!hasHandler(`${name}:${decoded.eventName}`)) continue;
      if (!blocks.has(log.number)) blocks.set(log.number, await context.client.request({ method: "eth_getBlockByNumber", params: [toHex(log.number), false] }));
      const hash = String(log.transactionHash).toLowerCase();
      if (!senders.has(hash)) senders.set(hash, String((await context.client.request({ method: "eth_getTransactionByHash", params: [hash] }))?.from ?? ""));
      const block = blocks.get(log.number);
      if (!block) throw new Error(`The node gave no block ${log.number}`);
      past.push({
        name: `${name}:${decoded.eventName}`,
        event: {
          name: decoded.eventName,
          args: decoded.args,
          log: { id: `${log.blockHash}-${toHex(log.index)}`, address: log.address, logIndex: log.index, data: log.data, topics: log.topics, blockHash: log.blockHash, blockNumber: log.number, transactionHash: hash },
          block: { number: log.number, timestamp: hexToBigInt(block.timestamp), hash: block.hash },
          transaction: { hash, from: senders.get(hash) },
        },
      });
    }
  }
  return past;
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
