import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

// @ts-expect-error Ponder's own source, see vitest.config.ts
import { createRequestQueue } from "ponder-source/utils/requestQueue.ts";
import { createClient, custom, http, parseAbi, type Transport } from "viem";
import { readContract } from "viem/actions";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";

import { isContractRefusal } from "../../src/rpc/contract-refusal";
import { withCheckedEmptyAnswers } from "../../src/rpc/empty-answers";
import { withFinalContractAnswers } from "../../src/rpc/final-contract-answers";

const abi = parseAbi(["function get() view returns (uint256)"]);
const REGISTRY = "0x00000000000000000000000000000000000000c0";
const GREEDY = "0x00000000000000000000000000000000000000aa"; // a module whose read burns all its gas
const OTHER = "0x00000000000000000000000000000000000000bb"; // a module of another community
const SEVEN = `0x${"0".repeat(63)}7`;

type Reply = { status?: number; error?: { code: number; message: string; data?: string }; delay?: number };
/** What the node answers to an eth_call, by address. A list is answered in order, its last reply for ever. */
const node = { replies: new Map<string, Reply[]>(), asked: new Map<string, number>() };
const answer = (address: string, ...replies: Reply[]) => node.replies.set(address, replies);
const asked = (address: string) => node.asked.get(address) ?? 0;

let server: Server;
let url: string;
beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", async () => {
      const { id, params } = JSON.parse(body);
      const address = String(params[0].to).toLowerCase();
      node.asked.set(address, asked(address) + 1);
      const replies = node.replies.get(address) ?? [{}];
      const reply = (replies.length > 1 ? replies.shift() : replies[0])!;
      if (reply.delay) await new Promise((resolve) => setTimeout(resolve, reply.delay));
      response.writeHead(reply.status ?? 200, { "content-type": "application/json" });
      response.end(JSON.stringify(reply.error ? { jsonrpc: "2.0", id, error: reply.error } : { jsonrpc: "2.0", id, result: SEVEN }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  node.replies.clear();
  node.asked.clear();
});

const quiet = { observe: () => {} };
const common = { metrics: { ponder_rpc_request_duration: quiet, ponder_rpc_request_lag: quiet }, logger: { warn: () => {}, debug: () => {} } };

/** The transport of ponder.config.ts, under Ponder's own request queue (which asks again) and the client it gives the handlers. */
const indexer = (base: Transport = http(url, { timeout: 200 })) => {
  const network = { name: "test", maxRequestsPerSecond: 50, transport: withCheckedEmptyAnswers(withFinalContractAnswers(base), REGISTRY)({}) };
  const queue = createRequestQueue({ network, common } as any);
  const client = createClient({ transport: custom({ request: queue.request as any }, { retryCount: 0 }) });
  return (address: `0x${string}`) =>
    readContract(client, { abi, address, functionName: "get" }).then(
      (value) => value,
      (error) => (isContractRefusal(error) ? "refused" : error)
    );
};

test.each<[string, Reply]>([
  ["as Anvil says it", { error: { code: -32603, message: "EVM error OutOfGas" } }],
  ["as geth says it", { error: { code: -32000, message: "out of gas" } }],
  ["as Hardhat says it", { error: { code: -32603, message: "VM Exception while processing transaction: out of gas" } }],
  ["as Parity says it", { error: { code: -32015, message: "VM execution error.", data: "Out of gas" } }],
])("a read that burns all its gas %s is refused at once, after one request", async (_case, reply) => {
  answer(GREEDY, reply);
  const started = Date.now();
  expect(await indexer()(GREEDY)).toBe("refused");
  expect(asked(GREEDY)).toBe(1);
  expect(Date.now() - started).toBeLessThan(1_000);
}, 10_000);

test("one hundred reads that burn all their gas do not hold the event of another community", async () => {
  answer(GREEDY, { error: { code: -32603, message: "EVM error OutOfGas" } });
  const read = indexer();
  const started = Date.now();
  const greedy = Array.from({ length: 100 }, () => read(GREEDY));
  const other = read(OTHER);
  expect(await Promise.all(greedy)).toEqual(Array(100).fill("refused"));
  expect(await other).toBe(7n);
  expect(asked(GREEDY)).toBe(100);
  expect(Date.now() - started).toBeLessThan(3_000);
}, 10_000);

test("a revert with its reason is still the answer of the contract, and is not asked again", async () => {
  answer(GREEDY, { error: { code: 3, message: "execution reverted: closed", data: "0x08c379a0" + "0".repeat(62) + "20" + "0".repeat(63) + "6" + "636c6f736564" + "0".repeat(52) } });
  expect(await indexer()(GREEDY)).toBe("refused");
  expect(asked(GREEDY)).toBe(1);
}, 10_000);

test.each<[string, Reply]>([
  ["a rate limit", { status: 429 }],
  ["a rate limit as a JSON-RPC error", { error: { code: -32005, message: "rate limit exceeded" } }],
  ["a timeout", { delay: 500 }],
  ["a node that is behind", { error: { code: -32000, message: "header not found" } }],
  ["a block beyond the head", { error: { code: -32000, message: "block number is beyond head" } }],
  ["a call that the node gave up", { error: { code: -32000, message: "execution aborted (timeout = 5s)" } }],
  ["an internal error of the node", { error: { code: -32603, message: "Internal error" } }],
  ["an unavailable node", { status: 503 }],
  ["a server error that quotes a revert", { status: 500, error: { code: -32603, message: "execution reverted" } }],
])("%s is asked again, and the read then has its answer", async (_case, reply) => {
  answer(OTHER, reply, {});
  expect(await indexer()(OTHER)).toBe(7n);
  expect(asked(OTHER)).toBeGreaterThanOrEqual(2);
}, 10_000);

test.each<[string, Reply]>([
  ["a rate limit", { status: 429 }],
  ["a timeout", { delay: 500 }],
  ["a node that is behind", { error: { code: -32000, message: "header not found" } }],
  ["a resource not found", { error: { code: -32001, message: "resource not found" } }],
  ["a resource unavailable", { error: { code: -32002, message: "resource unavailable" } }],
  ["an internal error of the node", { error: { code: -32603, message: "Internal error" } }],
  ["a server error that quotes a revert", { status: 500, error: { code: -32603, message: "execution reverted" } }],
])("%s that does not pass is a failure, never a refusal that skips the read", async (_case, reply) => {
  answer(OTHER, reply);
  const read = (address: `0x${string}`) =>
    readContract(createClient({ transport: withFinalContractAnswers(http(url, { timeout: 200 })) }), { abi, address, functionName: "get" }).catch((error) => error);
  expect(isContractRefusal(await read(OTHER))).toBe(false);
}, 10_000);

test("the retries of viem under Ponder's queue are kept for a failure of the node", async () => {
  answer(OTHER, { status: 429 }, { status: 429 }, {});
  const client = createClient({ transport: withFinalContractAnswers(http(url, { timeout: 200 })) });
  expect(await readContract(client, { abi, address: OTHER, functionName: "get" })).toBe(7n);
  expect(asked(OTHER)).toBe(3);
}, 10_000);
