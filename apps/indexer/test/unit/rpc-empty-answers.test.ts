import { createClient, custom } from "viem";
import { getCode, getStorageAt, readContract } from "viem/actions";
import { expect, test } from "vitest";

import { isContractRefusal } from "../../src/rpc/contract-refusal";
import { withCheckedEmptyAnswers } from "../../src/rpc/empty-answers";

const abi = [{ type: "function", name: "get", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }] as const;
const REGISTRY = "0x00000000000000000000000000000000000000c0";
const MODULE = "0x00000000000000000000000000000000000000aa";
const HASH = `0x${"ab".repeat(32)}`;
const SEVEN = `0x${"0".repeat(63)}7`;
const fail = (code: number, message: string) => () => {
  throw Object.assign(new Error(message), { code });
};

type Node = { call: unknown[]; code?: unknown; registryCode?: unknown; block?: unknown; storage?: unknown };

/** Reads through a node. `call` has its answers to eth_call in order, the last one for ever. */
const over = ({ call, code = "0x60", registryCode = "0x60", block = { hash: HASH }, storage }: Node) => {
  const answers = [...call];
  const asked: any[] = [];
  const request = async ({ method, params }: any) => {
    asked.push([method, ...params]);
    const answer =
      method === "eth_call" ? (answers.length > 1 ? answers.shift() : answers[0])
      : method === "eth_getCode" ? (params[0] === REGISTRY ? registryCode : code)
      : method === "eth_getBlockByNumber" ? block
      : storage;
    return typeof answer === "function" ? answer() : answer;
  };
  const client = createClient({ transport: withCheckedEmptyAnswers(custom({ request }, { retryCount: 0 }), REGISTRY) });
  return {
    asked,
    read: () => readContract(client, { abi, address: MODULE, functionName: "get", blockNumber: 5n }).catch((error) => (isContractRefusal(error) ? "refused" : "failed")),
    client,
  };
};

test("an answer with data costs no other request", async () => {
  const { read, asked } = over({ call: [SEVEN] });
  expect(await read()).toBe(7n);
  expect(asked).toHaveLength(1);
});

test("one empty answer of a contract that answers: the second answer counts, asked by the hash of the block", async () => {
  const { read, asked } = over({ call: ["0x", SEVEN] });
  expect(await read()).toBe(7n);
  expect(asked.slice(1)).toEqual([
    ["eth_getBlockByNumber", "0x5", false],
    ["eth_getCode", MODULE, { blockHash: HASH }],
    ["eth_call", expect.objectContaining({ to: MODULE }), { blockHash: HASH }],
  ]);
});

test("a contract without the function refuses", async () => {
  expect(await over({ call: ["0x"] }).read()).toBe("refused");
});

test("a contract that reverts the second time refuses", async () => {
  expect(await over({ call: ["0x", fail(3, "execution reverted")] }).read()).toBe("refused");
});

test("a module without code refuses, if the node has that block and the code of the registry", async () => {
  expect(await over({ call: ["0x"], code: "0x" }).read()).toBe("refused");
});

test.each<[string, Node]>([
  ["no result", { call: [undefined] }],
  ["null", { call: [null] }],
  ["no result the second time", { call: ["0x", null] }],
  ["the code is missing", { call: ["0x"], code: null }],
  ["the code cannot be read", { call: ["0x"], code: fail(-32000, "missing trie node") }],
  ["the node does not have the block", { call: ["0x"], code: "0x", block: null }],
  ["the node does not know the hash of the block", { call: ["0x"], code: fail(-32000, "header for hash not found") }],
  ["the node has no code of the registry either", { call: ["0x"], code: "0x", registryCode: "0x" }],
  ["the code of the registry is missing", { call: ["0x"], code: "0x", registryCode: null }],
])("a failure of the node, not of the contract: %s", async (_case, node) => {
  expect(await over(node).read()).toBe("failed");
});

test("code and storage are checked too", async () => {
  expect(await getCode(over({ call: [], code: "0x" }).client, { address: MODULE })).toBeUndefined();
  await expect(getCode(over({ call: [], code: "0x", registryCode: "0x" }).client, { address: MODULE })).rejects.toThrow("no answer");
  for (const missing of [null, undefined, "0x"]) {
    await expect(getStorageAt(over({ call: [], storage: missing }).client, { address: MODULE, slot: "0x0" })).rejects.toThrow("no answer");
  }
});
