import { describe, expect, it } from "vitest";
import { decodeFunctionData, erc20Abi, encodeFunctionData, getAddress, zeroAddress, type Abi } from "viem";

import artifact from "../../../abis/WorkOffers.json";
import { approveArgs, offerCall, publishArgs, treasuryPublishCalls } from "../../../lib/work-offers/calls";
import { DAY, MODULE, USDC, WORKER } from "./helpers";

const abi = artifact.abi as Abi;

describe("offerCall: the exact call of each action", () => {
  it.each([
    [{ action: "take" }, { functionName: "take", args: [4n] }],
    [{ action: "giveBack" }, { functionName: "giveBack", args: [4n] }],
    [{ action: "deliver", engagementId: 12n }, { functionName: "deliver", args: [4n, 12n] }],
    [{ action: "startReview" }, { functionName: "startReview", args: [4n] }],
    [{ action: "accept", token: 9n }, { functionName: "accept", args: [4n, 9n] }],
    [{ action: "object", uri: "ipfs://e", token: 9n }, { functionName: "object", args: [4n, "ipfs://e", 9n], valueFrom: "arbitrationCost", valueFromArgs: [4n] }],
    [{ action: "disputeRejection", uri: "ipfs://e" }, { functionName: "disputeRejection", args: [4n, "ipfs://e"], valueFrom: "arbitrationCost", valueFromArgs: [4n] }],
    [{ action: "submitEvidence", uri: "ipfs://e", token: 0n }, { functionName: "submitEvidence", args: [4n, "ipfs://e", 0n] }],
    [{ action: "settle" }, { functionName: "settle", args: [4n] }],
    [{ action: "reopen" }, { functionName: "reopen", args: [4n] }],
    [{ action: "cancel", token: 9n }, { functionName: "cancel", args: [4n, 9n] }],
    [{ action: "chooseWorker", worker: WORKER, token: 9n }, { functionName: "chooseWorker", args: [4n, WORKER, 9n] }],
    [{ action: "chooseWorker", worker: null, token: 0n }, { functionName: "chooseWorker", args: [4n, zeroAddress, 0n] }],
  ] as const)("%o", (input, expected) => {
    const call = offerCall(4n, input);
    expect(call).toEqual(expected);
    // and the contract's ABI takes it
    expect(() => encodeFunctionData({ abi, functionName: call.functionName, args: call.args } as never)).not.toThrow();
  });
});

describe("publishing", () => {
  const terms = { actionTypeId: 3n, currency: USDC, amount: 5n, deliveryDays: 7, chosenWorker: null, descriptionUri: "ipfs://d" };
  it("publish arguments, with the days in seconds", () => {
    expect(publishArgs(terms)).toEqual([3n, USDC, 5n, 7 * DAY, zeroAddress, "ipfs://d"]);
    expect(publishArgs({ ...terms, chosenWorker: WORKER })[4]).toBe(WORKER);
  });
  it("approves the module for exactly the amount", () => {
    expect(approveArgs(MODULE, 5n)).toEqual([MODULE, 5n]);
  });
  it("the treasury's two calls, in order: approve and publish", () => {
    const [approve, publish] = treasuryPublishCalls(MODULE, terms);
    expect(approve.to).toBe(USDC);
    expect(decodeFunctionData({ abi: erc20Abi, data: approve.data })).toEqual({ functionName: "approve", args: [getAddress(MODULE), 5n] });
    expect(publish.to).toBe(MODULE);
    expect(decodeFunctionData({ abi, data: publish.data })).toEqual({ functionName: "publish", args: [3n, getAddress(USDC), 5n, 7 * DAY, zeroAddress, "ipfs://d"] });
  });
});
