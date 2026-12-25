import { createClient, custom, encodeAbiParameters, http, parseAbi } from "viem";
import { readContract } from "viem/actions";
import { expect, test } from "vitest";

import { isContractRefusal } from "../../src/rpc/contract-refusal";

const abi = parseAbi(["function get() view returns (string)"]);
const address = "0x00000000000000000000000000000000000000aa";
const reason = `0x08c379a0${encodeAbiParameters([{ type: "string" }], ["rate limit"]).slice(2)}`;

/** The error viem gives for what a node answers, without any error built by hand. */
const failure = async (answer: () => unknown) => {
  const client = createClient({ transport: custom({ request: async () => answer() }, { retryCount: 0 }) });
  return readContract(client, { abi, address, functionName: "get" }).then(
    () => expect.unreachable(),
    (error) => error
  );
};
const rpcError = (code: number, message: string, data?: string) => () => {
  throw Object.assign(new Error(message), { code, data });
};

test.each<[string, () => unknown]>([
  ["a revert with a reason", rpcError(3, "execution reverted: rate limit", reason)],
  ["a revert without data", rpcError(3, "execution reverted")],
  ["a revert with the generic code of old nodes", rpcError(-32000, "execution reverted")],
  ["a revert with the code of an internal error", rpcError(-32603, "execution reverted")],
  ["an invalid opcode", rpcError(-32000, "invalid opcode: INVALID")],
  ["an endless loop", rpcError(-32000, "out of gas")],
  ["an endless loop as Anvil says it", rpcError(-32603, "EVM error OutOfGas")],
  ["an empty answer, once src/rpc/empty-answers.ts has checked it", () => "0x"],
  ["a revert as Parity and its family say it", rpcError(-32015, "VM execution error.", "Reverted 0x")],
  ["a revert as Nethermind says it", rpcError(-32015, "VM execution error.", "revert")],
  ["a revert as Hardhat says it", rpcError(-32603, "VM Exception while processing transaction: reverted with custom error 'X()'")],
  ["data that is not what the ABI says", () => `0x${"ff".repeat(32)}`],
])("%s is an answer of the contract", async (_case, answer) => {
  expect(isContractRefusal(await failure(answer))).toBe(true);
});

test.each<[string, () => unknown]>([
  ["an internal error of the node", rpcError(-32603, "Internal error")],
  ["a rate limit", rpcError(-32005, "rate limit exceeded")],
  ["a rate limit with the generic code", rpcError(-32000, "too many requests")],
  ["a block the node does not have yet", rpcError(-32000, "header not found")],
  ["a call that the node gave up", rpcError(-32000, "execution aborted (timeout = 5s)")],
  ["an execution error without its reason", rpcError(-32015, "VM execution error.")],
  ["an execution error of the node itself", rpcError(-32015, "VM execution error.", "state not available")],
  ["an error without a code", rpcError(undefined as any, "socket hang up")],
])("%s is not", async (_case, answer) => {
  expect(isContractRefusal(await failure(answer))).toBe(false);
});

test("a node that is down, and an error of our own code, are not", async () => {
  const down = createClient({ transport: http("http://127.0.0.1:1", { retryCount: 0 }) });
  expect(isContractRefusal(await readContract(down, { abi, address, functionName: "get" }).catch((error) => error))).toBe(false);
  expect(isContractRefusal(await readContract(down, { abi: undefined as any, address, functionName: "get" }).catch((error) => error))).toBe(false);
  expect(isContractRefusal(new TypeError("fetch failed"))).toBe(false);
});
