import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, keccak256, stringToHex, toHex, type Abi, type Hex } from "viem";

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

type Options = { raw?: boolean; emitter?: string };

/** Sends events to the real handlers with the fields Ponder 0.7.17 gives, no more, over one of its two stores. */
export const createChain = (store: Awaited<ReturnType<typeof createRealStore>>, mode: "realtime" | "historical", client: Record<string, unknown> = {}) => {
  let block = 100;
  const sent: Array<[string, any]> = [];

  const deliver = async (name: string, event: any) => {
    await emit(name, event, { db: store[mode], network: { name: "test", chainId: 31337 }, contracts: { CommunityRegistry: { address: REGISTRY } }, client });
    if (mode === "historical") await store.historical.flush();
  };
  const send = async (name: string, args: Record<string, unknown>, { raw = false, emitter = MODULE }: Options = {}) => {
    const [contract, eventName] = name.split(":") as [string, string];
    block += 1;
    const { args: decoded, data, topics } = logOf(contract, eventName, args, raw);
    const event = {
      name: eventName,
      args: decoded,
      log: { id: `${block}-0`, address: emitter, logIndex: 0, data, topics },
      block: { number: BigInt(block), timestamp: 1_700_000_000n + BigInt(block) },
      transaction: { hash: toHex(block, { size: 32 }), from: ALICE },
    };
    sent.push([name, event]);
    await deliver(name, event);
    return event;
  };
  return {
    send,
    deliver,
    /** The registry gives the contract its role in a community, as `setModuleAddress` does. */
    register: (name: string, communityId = 1n, emitter = MODULE, oldAddress = ZERO) =>
      send("CommunityRegistry:ModuleAddressUpdated", {
        communityId,
        moduleKey: keccak256(stringToHex(name)),
        oldAddress,
        newAddress: emitter,
        updatedBy: ALICE,
      }, { emitter: REGISTRY }),
    /** The same events again, as after a restart. */
    replay: async () => {
      for (const [name, event] of [...sent]) await deliver(name, event);
    },
  };
};
