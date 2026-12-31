import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient, custom, decodeEventLog, encodeAbiParameters, encodeEventTopics, keccak256, stringToHex, toFunctionSelector, toHex, type Abi, type Hex } from "viem";
import { readContract as readWithViem } from "viem/actions";

import { emit } from "./ponder-stub";
import type { createRealStore } from "./real-store";

export const ZERO = "0x0000000000000000000000000000000000000000";
export const MODULE = "0x00000000000000000000000000000000000000aa";
export const REGISTRY = "0x00000000000000000000000000000000000000c0";
export const ALICE = "0x00000000000000000000000000000000000000a1";

export const abiOf = (contract: string) => JSON.parse(readFileSync(join(__dirname, `../../abis/${contract}.json`), "utf8")).abi as Abi;

/** The log as a contract encodes it, and its arguments as Ponder decodes them. `raw` replaces texts with any bytes. */
const logOf = (contract: string, eventName: string, args: Record<string, unknown>, raw: boolean) => {
  const abi = abiOf(contract);
  const inputs = (abi.find((item) => item.type === "event" && item.name === eventName) as any).inputs as any[];
  const inData = inputs.filter((input) => !input.indexed);
  const topics = encodeEventTopics({ abi, eventName, args } as any) as [Hex, ...Hex[]];
  const data = encodeAbiParameters(
    inData.map((input) => (raw && input.type === "string" ? { ...input, type: "bytes" } : input)),
    inData.map((input) => args[input.name])
  );
  return { data, topics, args: decodeEventLog({ abi, data, topics }).args };
};

/**
 * `deliver: false` is a log that Ponder does not give to the handlers: live indexing does not know the contract yet.
 * A reindex gives it. Both are on the chain, where `eth_getLogs` finds them.
 */
type Options = { raw?: boolean; emitter?: string; deliver?: boolean; logIndex?: number; /** in the block of the previous log */ sameBlock?: boolean };

/** The selector the deploy restricts to MEMBERSHIP_TOKEN_MINTER_ROLE on the membership token. */
export const MINT_SELECTOR = toFunctionSelector("mint(address,uint256,string)");

/** What a contract answers to the reads the indexer makes about its community. A read it lacks reverts. */
export type Deployed = { communityId?: bigint | ((request: any) => unknown); authority?: string; token?: string; safe?: string; guard?: string };

/** The answer of a contract that reverts, as viem gives it. */
const reverting = createClient({
  transport: custom({ request: async () => { throw Object.assign(new Error("execution reverted"), { code: 3 }); } }, { retryCount: 0 }),
});

const GUARD_STORAGE_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";

let chains = 0;

/** Sends events to the real handlers with the fields Ponder 0.7.17 gives, no more, over one of its two stores. */
export const createChain = (store: Awaited<ReturnType<typeof createRealStore>>, mode: "realtime" | "historical", client: Record<string, any> = {}) => {
  let block = 100;
  const chainNumber = ++chains; // two chains of a test file never share a block hash
  const sent: Array<[string, any]> = [];
  const calls = new Map<string, number>(); // RPC requests by method
  const codeReads: Array<{ address: string; at: number }> = []; // every eth_getCode, in order
  const contractReads: string[] = []; // every readContract, as `address:function`
  const logs: any[] = []; // every log of the chain, delivered or not
  const deployed = new Map<string, Deployed & { at: number }>();
  const modules = new Map<bigint, Record<string, string>>(); // the registry record of each community
  const roles = new Map<string, bigint>(); // `manager:target:selector` -> role, as setTargetFunctionRole leaves it
  /** A node that fails, by method, until it is cleared. */
  /** A node that fails, by method: with `error` (no answer at all by default), after `skip` calls, `times` times (always by default). */
  const failing = new Map<string, { error: () => unknown; skip: number; times: number }>();
  const nodeDown = (method: string) => Object.assign(new Error(`fetch failed: ${method}`), { name: "HttpRequestError", cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });

  const codeAt = (address: string, at: number) => {
    const known = deployed.get(address.toLowerCase())?.at ?? logs.find((log) => log.address === address.toLowerCase())?.blockNumber;
    return known !== undefined && at >= known ? "0x60" : "0x";
  };

  const chainClient = {
    ...client,
    readContract: async (request: any) => {
      const address = String(request.address).toLowerCase();
      const contract = deployed.get(address);
      const { functionName } = request;
      contractReads.push(`${address}:${functionName}`);
      if (address === REGISTRY && functionName === "getCommunityModules") {
        const abi = abiOf("CommunityRegistry");
        const fields = ((abi.find((item: any) => item.name === "getCommunityModules") as any).outputs[0].components as any[]).map((c) => c.name);
        const record = modules.get(BigInt(request.args[0])) ?? {};
        return Object.fromEntries(fields.map((field: string) => [field, record[field] ?? ZERO]));
      }
      if (functionName === "getTargetFunctionRole") {
        return roles.get(`${address}:${String(request.args[0]).toLowerCase()}:${String(request.args[1]).toLowerCase()}`) ?? 0n;
      }
      if (contract && ["communityId", "authority", "token", "safe"].includes(functionName)) {
        const value = (contract as any)[functionName];
        if (value === undefined) return readWithViem(reverting, request);
        return typeof value === "function" ? value(request) : value;
      }
      return client.readContract ? client.readContract(request) : undefined;
    },
    getCode: async (request: any) => {
      const at = Number(request.blockNumber ?? block);
      codeReads.push({ address: String(request.address).toLowerCase(), at });
      if (client.beforeCode) await client.beforeCode(request);
      const answer = (await client.getCode?.(request)) ?? codeAt(request.address, at);
      // src/rpc/empty-answers.ts: an empty answer is believed only where the registry has code
      if (answer === "0x" && client.registryAt !== undefined && at < client.registryAt) {
        throw new Error("The node gave no answer that can be believed to eth_getCode: it does not have the code of the registry");
      }
      return answer;
    },
    getStorageAt: async (request: any) => {
      const guard = deployed.get(String(request.address).toLowerCase())?.guard;
      if (guard && request.slot === GUARD_STORAGE_SLOT) return `0x${guard.slice(2).padStart(64, "0")}`;
      return client.getStorageAt?.(request);
    },
    request: async ({ method, params }: { method: string; params: any[] }) => {
      if (client.beforeRequest) await client.beforeRequest(method, params);
      const failure = failing.get(method);
      if (failure && failure.skip > 0) failure.skip -= 1;
      else if (failure && failure.times > 0) {
        failure.times -= 1;
        calls.set(method, (calls.get(method) ?? 0) + 1);
        throw failure.error();
      }
      calls.set(method, (calls.get(method) ?? 0) + 1);
      if (method === "eth_getLogs") {
        const [{ address, fromBlock, toBlock }] = params;
        // The node's limit of blocks per eth_getLogs, as src/rpc/get-logs-range-limit.ts rejects it before the node does
        if (client.maxLogRange && Number(toBlock) - Number(fromBlock) >= client.maxLogRange) throw Object.assign(new Error(`Max range: ${client.maxLogRange}`), { details: `Max range: ${client.maxLogRange}` });
        const found = logs.filter((log) => log.address === String(address).toLowerCase() && log.blockNumber >= Number(fromBlock) && log.blockNumber <= Number(toBlock)).map((log) => log.rpc);
        // A node that refuses too many results, in its own words (Infura: -32005)
        if (client.maxLogs && found.length > client.maxLogs) throw Object.assign(new Error(`query returned more than ${client.maxLogs} results`), { code: -32005 });
        return found;
      }
      if (method === "eth_getBlockByNumber") {
        const number = Number(params[0]);
        const transactions = logs.filter((log) => log.blockNumber === number).map((log) => (params[1] ? { hash: log.rpc.transactionHash, from: ALICE } : log.rpc.transactionHash));
        return { number: toHex(number), hash: toHex(number, { size: 32 }), timestamp: toHex(1_700_000_000 + number), transactions };
      }
      if (method === "eth_getTransactionByHash") return { hash: params[0], from: ALICE };
      throw new Error(`the test chain does not answer ${method}`);
    },
  };

  const deliver = async (name: string, event: any) => {
    await emit(name, event, { db: store[mode], network: { name: "test", chainId: 31337 }, contracts: { CommunityRegistry: { address: REGISTRY } }, client: chainClient });
    if (mode === "historical") await store.historical.flush();
  };
  const send = async (name: string, args: Record<string, unknown>, { raw = false, emitter = MODULE, deliver: delivered = true, logIndex = 0, sameBlock = false }: Options = {}) => {
    const [contract, eventName] = name.split(":") as [string, string];
    if (!sameBlock) block += 1;
    const { args: decoded, data, topics } = logOf(contract, eventName, args, raw);
    const transactionHash = toHex(block, { size: 32 });
    const address = emitter.toLowerCase();
    const event = {
      name: eventName,
      args: decoded,
      log: { id: `${block}-${logIndex}`, address: emitter, logIndex, data, topics },
      block: { number: BigInt(block), timestamp: 1_700_000_000n + BigInt(block), hash: toHex((BigInt(chainNumber) << 64n) + BigInt(block), { size: 32 }) },
      transaction: { hash: transactionHash, from: ALICE },
    };
    logs.push({
      address,
      blockNumber: block,
      rpc: { address, topics, data, blockNumber: toHex(block), logIndex: toHex(logIndex), transactionHash, blockHash: transactionHash, transactionIndex: "0x0", removed: false },
    });
    if (!delivered) return event;
    sent.push([name, event]);
    await deliver(name, event);
    return event;
  };
  return {
    send,
    deliver,
    /** Blocks pass with nothing in them. */
    mine: (blocks: number) => {
      block += blocks;
    },
    /** RPC requests made so far, by method. */
    calls,
    codeReads,
    contractReads,
    /** The node fails for `method` until `recover`. */
    fail: (method: string, { error = () => nodeDown(method), skip = 0, times = Infinity }: { error?: () => unknown; skip?: number; times?: number } = {}) =>
      failing.set(method, { error, skip, times }),
    recover: () => failing.clear(),
    /** The indexer starts again on a store that Ponder took back to before these events: every event is given again. */
    restart: async (fresh: typeof store) => {
      store = fresh;
      for (const [name, event] of [...sent]) await deliver(name, event);
    },
    /** The admin of `manager` restricts a function of `target` to a role (`setTargetFunctionRole`), which the manager announces. */
    wire: (manager: string, target: string, { selector = MINT_SELECTOR, role = 11n, deliver = true, logIndex = 0 }: { selector?: string; role?: bigint; deliver?: boolean; logIndex?: number } = {}) => {
      roles.set(`${manager.toLowerCase()}:${target.toLowerCase()}:${selector.toLowerCase()}`, role);
      return send("ShiftAccessManager:TargetFunctionRoleUpdated", { target, selector, roleId: role }, { emitter: manager, deliver, logIndex });
    },
    /** A contract appears on the chain at the next block. */
    deploy: (address: string, contract: Deployed = {}) => {
      block += 1;
      const entry = { ...contract, at: block };
      deployed.set(address.toLowerCase(), entry);
      return entry;
    },
    /**
     * The registry gives the contract its role in a community, as `setModuleAddress` does. A contract that was not
     * deployed with `deploy` says it is of that community.
     */
    register: (name: string, communityId = 1n, emitter = MODULE, oldAddress = ZERO, options: Options = {}) => {
      const address = emitter.toLowerCase();
      const firstLog = logs.find((log) => log.address === address)?.blockNumber;
      if (!deployed.has(address)) deployed.set(address, { communityId, at: firstLog ?? block + 1 });
      modules.set(communityId, { ...modules.get(communityId), [name]: emitter });
      return send("CommunityRegistry:ModuleAddressUpdated", {
        communityId,
        moduleKey: keccak256(stringToHex(name)),
        oldAddress,
        newAddress: emitter,
        updatedBy: ALICE,
      }, { ...options, emitter: REGISTRY });
    },
    /** The registry already has these contracts for the community, as at the end of a block that registers several. */
    record: (communityId: bigint, fields: Record<string, string>) => {
      modules.set(communityId, { ...modules.get(communityId), ...fields });
    },
    /** The same events again, as after a restart. */
    replay: async () => {
      for (const [name, event] of [...sent]) await deliver(name, event);
    },
  };
};
