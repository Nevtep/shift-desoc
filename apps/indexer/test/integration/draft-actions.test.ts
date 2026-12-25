import { createClient, custom, encodeAbiParameters, encodeFunctionResult, keccak256 } from "viem";
import { readContract as readWithViem } from "viem/actions";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { drafts } from "../../ponder.schema";
import { ALICE, MODULE, abiOf, createChain } from "../support/chain-events";
import { createRealStore } from "../support/real-store";

import "../../src/index";

// SHI-357: the event carries only the hash, the actions are read from the contract.

const abi = abiOf("DraftsManager");
const ZERO_HASH = `0x${"0".repeat(64)}` as const;
const actions = {
  targets: ["0x00000000000000000000000000000000000000B1", "0x00000000000000000000000000000000000000b2"],
  values: [0n, 2n ** 200n],
  calldatas: ["0x1234", "0x"],
} as const;
const hash = keccak256(
  encodeAbiParameters([{ type: "address[]" }, { type: "uint256[]" }, { type: "bytes[]" }], [actions.targets, actions.values, actions.calldatas])
);

let store: Awaited<ReturnType<typeof createRealStore>>;
let logged: ReturnType<typeof vi.spyOn>;
const readContract = vi.fn();

beforeEach(async () => {
  store = await createRealStore();
  readContract.mockReset();
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await store.close().catch(() => {});
});

/** The node answers with the contract's ABI and viem decodes with the handler's, so an ABI that drifted fails here. */
const node = (answer: () => unknown) => {
  const client = createClient({ transport: custom({ request: async () => answer() }, { retryCount: 0 }) });
  readContract.mockImplementation((request) => readWithViem(client, request));
};
const answer = (bundle: Record<string, unknown>) =>
  node(() => encodeFunctionResult({ abi, functionName: "getDraft", result: [1n, 4n, ALICE, [ALICE], bundle, ["ipfs://v"], 0, 1n, 0n, 0n, 0n] } as any));
const fail = (code: number, message: string) =>
  node(() => {
    throw Object.assign(new Error(message), { code });
  });

// The DraftsManager counts once its community registers it (SHI-359)
const create = async (actionsHash: string = hash) => {
  const chain = createChain(store, "realtime", { readContract });
  await chain.register("draftsManager");
  return chain.send("DraftsManager:DraftCreated", {
    draftId: 1n,
    communityId: 1n,
    requestId: 4n,
    author: ALICE,
    actionsHash,
    versionCID: "ipfs://v",
  });
};

describe("the actions of a draft", () => {
  test("a draft with two actions is stored with them, and its hash matches", async () => {
    answer({ ...actions, actionsHash: hash });
    await create();
    expect(await store.rows(drafts)).toEqual([
      expect.objectContaining({ targets: actions.targets.map((one) => expect.stringMatching(new RegExp(one, "i"))), values: ["0", String(2n ** 200n)], calldatas: ["0x1234", "0x"], actionsHash: hash }),
    ]);
    expect(readContract).toHaveBeenCalledWith(expect.objectContaining({ address: MODULE, functionName: "getDraft", args: [1n] }));
    expect(logged).not.toHaveBeenCalled();
  });

  test("a draft with options keeps the hash of the event: its own actions are empty", async () => {
    answer({ targets: [], values: [], calldatas: [], actionsHash: ZERO_HASH });
    await create(hash);
    expect(await store.rows(drafts)).toEqual([expect.objectContaining({ targets: [], actionsHash: hash })]);
  });

  test("a contract that refuses to answer leaves the draft without actions, and an error in the log", async () => {
    fail(3, "execution reverted");
    await create();
    expect(await store.rows(drafts)).toEqual([expect.objectContaining({ targets: [], actionsHash: hash })]);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  test("a node that does not answer is not taken for a draft without actions", async () => {
    fail(-32603, "Internal error");
    await expect(create()).rejects.toThrow();
    expect(await store.rows(drafts)).toEqual([]);
  });
});
