import { createClient, custom, encodeAbiParameters, encodeFunctionResult, keccak256, stringToHex, toHex } from "viem";
import { readContract as readWithViem } from "viem/actions";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { cohortInvestors, cohorts, comments, drafts, emitterMappingActive, emitterMappingWindows, investmentRounds, investorApprovalContracts, jurorAssignments, jurorSelections, marketplaceConfig, marketplaceOrders, modulePauseState, paramChanges, proposals, requests, roundMilestones, treasurySafeAddresses, unmappedEmitterAlerts, valuableActions } from "../../ponder.schema";
import { ALICE, MODULE, ZERO, abiOf, createChain } from "../support/chain-events";
import { createRealStore } from "../support/real-store";

import "../../src/commerce/marketplace-handlers";
import "../../src/economy/cohort-handlers";
import "../../src/economy/module-pause-handlers";
import "../../src/economy/round-handlers";
import "../../src/index";
import "../../src/params/param-handlers";

// SHI-355: any community admin can register any contract, and its events can say anything. Real logs through the real
// handlers into the two stores of Ponder.

const HOSTILE = "0x00000000000000000000000000000000000000ee";
const REAL_PARAMS = "0x00000000000000000000000000000000000000cc";
const BYTES32 = `0x${"11".repeat(32)}` as const;

let store: Awaited<ReturnType<typeof createRealStore>>;
let logged: ReturnType<typeof vi.spyOn>;
const readContract = vi.fn();
const getCode = vi.fn();
const getStorageAt = vi.fn();

beforeEach(async () => {
  store = await createRealStore();
  for (const mock of [readContract, getCode, getStorageAt]) mock.mockReset();
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await store.close().catch(() => {});
});

/** viem over what the node answers, so its errors are the real ones. */
const node = (answer: () => unknown) => {
  const client = createClient({ transport: custom({ request: async () => answer() }, { retryCount: 0 }) });
  readContract.mockImplementation((request) => readWithViem(client, request));
};
const fail = (code: number, message: string) =>
  node(() => {
    throw Object.assign(new Error(message), { code });
  });

describe.each(["realtime", "historical"] as const)("%s", (mode) => {
  let chain: ReturnType<typeof createChain>;
  beforeEach(() => {
    chain = createChain(store, mode, { readContract, getCode, getStorageAt });
  });

  const request = (requestId: bigint, { title = "t", communityId = 1n, emitter = MODULE } = {}) =>
    chain.send("RequestHub:RequestCreated", { requestId, communityId, author: ALICE, title, cid: `ipfs://${title}`, tags: [] }, { emitter });
  const closeRequest = (requestId: bigint, emitter = MODULE) =>
    chain.send("RequestHub:RequestStatusChanged", { requestId, newStatus: 2, moderator: ALICE }, { emitter });
  const round = () => chain.send("InvestmentCohortManager:RoundCreated", { cohortId: 1n, termsHash: BYTES32, tranches: 3, arbitrator: ZERO });
  const requestsOf = async () => (await store.rows(requests)).map((row) => [row.communityId, row.requestId, row.cid]);

  describe("an event that cannot be applied is skipped, and the next ones are indexed", () => {
    test("an update of a row that does not exist", async () => {
      await chain.register("requestHub");
      const { transaction } = await closeRequest(7n);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged).toHaveBeenCalledWith(expect.stringContaining("event skipped"), {
        event: "RequestHub:RequestStatusChanged",
        contract: MODULE,
        transaction: transaction.hash,
        logIndex: 0,
        block: "102",
        reason: expect.stringContaining("requests"),
      });
      await request(1n);
      expect(await requestsOf()).toEqual([[1, 1, "ipfs://t"]]);
    });

    test.each([
      ["a round", "investmentCohortManager", round, investmentRounds],
      [
        "an order",
        "marketplace",
        () => chain.send("Marketplace:OrderCreated", { orderId: 1n, offerId: 1n, buyer: ALICE, amount: 1n, resourceId: 0n, deliverBy: 1n }),
        marketplaceOrders,
      ],
    ])("%s that its contract refuses to read", async (_case, module, send, table) => {
      await chain.register(module);
      fail(3, "execution reverted");
      await send();
      expect(await store.rows(table)).toEqual([]);
      expect(logged).toHaveBeenCalledTimes(1);
    });

    test("a round whose lists have different lengths: nothing of it is written", async () => {
      await chain.register("investmentCohortManager");
      const abi = abiOf("InvestmentCohortManager");
      const terms = { documentHash: BYTES32, deadline: 1n, objectionWindow: 1n, trancheBps: [1, 2, 3], milestoneHashes: [BYTES32], dueDates: [1n] };
      const outputs = (abi.find((item: any) => item.name === "getRound") as any).outputs;
      const empty = (output: any): unknown =>
        output.type.endsWith("[]") ? [] : output.type === "tuple" ? Object.fromEntries(output.components.map((c: any) => [c.name, (terms as any)[c.name] ?? empty(c)])) : output.type === "address" ? ZERO : output.type === "bool" ? false : output.type === "bytes32" ? BYTES32 : /^u?int(8|16|24|32)$/.test(output.type) ? 0 : 0n;
      node(() => encodeFunctionResult({ abi, functionName: "getRound", result: outputs.map(empty) } as any));
      await round();
      expect(await store.rows(investmentRounds)).toEqual([]);
      expect(await store.rows(roundMilestones)).toEqual([]);
      expect(logged).toHaveBeenCalledTimes(1);
    });

    describe("the options of a proposal", () => {
      const options = (targets: string[][], values: bigint[][], calldatas: string[][]) =>
        chain.send("ShiftGovernor:MultiChoiceOptionsCommitted", { proposalId: 1n, optionsHash: BYTES32, targets, values, calldatas });
      beforeEach(async () => {
        await chain.register("governor");
        await chain.send("ShiftGovernor:ProposalCreated", { proposalId: 1n, proposer: ALICE, targets: [], values: [], signatures: [], calldatas: [], voteStart: 1n, voteEnd: 2n, description: "d" });
      });

      test.each<[string, string[][], bigint[][], string[][]]>([
        ["fewer values", [[ALICE], [ALICE]], [[0n]], [["0x"], ["0x"]]],
        ["fewer calldatas", [[ALICE], [ALICE]], [[0n], [0n]], [["0x"]]],
        ["fewer targets", [[ALICE]], [[0n], [0n]], [["0x"], ["0x"]]],
        ["an option with fewer values", [[ALICE, ALICE]], [[0n]], [["0x", "0x"]]],
      ])("%s", async (_case, targets, values, calldatas) => {
        await options(targets, values, calldatas);
        expect(await store.rows(proposals)).toEqual([expect.objectContaining({ multiChoiceBundles: null })]);
        expect(logged).toHaveBeenCalledTimes(1);
      });

      test("complete lists are stored", async () => {
        await options([[ALICE], []], [[5n], []], [["0x"], []]);
        const [{ multiChoiceBundles }] = (await store.rows(proposals)) as any;
        expect(multiChoiceBundles.map((bundle: any) => bundle.values)).toEqual([["5"], []]);
        expect(logged).not.toHaveBeenCalled();
      });
    });

    test("a jury with fewer powers than jurors", async () => {
      await chain.register("verifierManager");
      await chain.send("VerifierManager:JurorsSelected", { engagementId: 1n, communityId: 1n, jurors: [ALICE, MODULE], powers: [1n], seed: 1n, weighted: true });
      expect(await store.rows(jurorAssignments)).toEqual([]);
      expect(await store.rows(jurorSelections)).toEqual([]);
      expect(logged).toHaveBeenCalledTimes(1);
    });

    test("an event that fails after its first write leaves nothing of it", async () => {
      await chain.register("draftsManager");
      readContract.mockResolvedValue([1n, 1n, ALICE, [], { targets: [], values: [], calldatas: [] }]);
      await chain.send("DraftsManager:DraftCreated", { draftId: 1n, communityId: 1n, requestId: 1n, author: ALICE, actionsHash: BYTES32, versionCID: "v" });
      const before = await store.rows(drafts);
      await chain.send("DraftsManager:ProposalOutcomeUpdated", { draftId: 1n, proposalId: 9n, outcome: 4 });
      expect(await store.rows(drafts)).toEqual(before);
      expect(logged).toHaveBeenCalledTimes(1);
    });

    test("a step of a valuable action that was never created", async () => {
      await chain.register("valuableActionRegistry");
      await chain.send("ValuableActionRegistry:ValuableActionDeactivated", { id: 1n, deactivator: ALICE });
      expect(await store.rows(valuableActions)).toEqual([]);
      expect(logged).toHaveBeenCalledTimes(1);
    });

    test("indexing the same events twice gives the same rows", async () => {
      await chain.register("requestHub");
      await closeRequest(1n);
      await request(1n);
      await closeRequest(1n);
      const once = await store.rows(requests);
      expect(once).toEqual([expect.objectContaining({ requestId: 1 })]);
      await chain.replay();
      expect(await store.rows(requests)).toEqual(once);
    });
  });

  describe("an id beyond the last one its column holds: every event of the item is skipped", () => {
    const LAST = 2n ** 31n - 1n;
    const tooLarge = [LAST + 1n, LAST + 2n, 2n ** 256n - 1n];

    test("a request, also as the subject of a comment", async () => {
      await chain.register("requestHub");
      for (const requestId of [...tooLarge, LAST]) {
        await request(requestId, { title: String(requestId) });
        await closeRequest(requestId);
      }
      const comment = (commentId: bigint, requestId: bigint) => chain.send("RequestHub:CommentPosted", { requestId, commentId, author: ALICE, cid: "c", parentCommentId: 0n });
      await comment(1n, LAST + 1n);
      await comment(2n, LAST);
      expect(await store.rows(requests)).toEqual([expect.objectContaining({ id: `1:${LAST}`, requestId: Number(LAST), cid: `ipfs://${LAST}`, status: "ARCHIVED" })]);
      expect(await store.rows(comments)).toEqual([expect.objectContaining({ commentId: 2, requestId: Number(LAST) })]);
      expect(logged).toHaveBeenCalledTimes(2 * tooLarge.length + 1);
      expect(logged).toHaveBeenCalledWith(expect.stringContaining("event skipped"), expect.objectContaining({ event: "RequestHub:RequestCreated", reason: expect.stringContaining("requestId") }));
    });

    test("a cohort", async () => {
      await chain.register("cohortRegistry");
      for (const cohortId of [...tooLarge, LAST]) {
        await chain.send("CohortRegistry:CohortCreated", { communityId: 1n, cohortId, projectId: 1n, shareBps: 1, targetRoiBps: 1, targetAmount: 1n, minAmount: 1n, termsHash: BYTES32 });
        await chain.send("CohortRegistry:InvestmentAdded", { cohortId, investor: ALICE, amount: 5n, tokenId: 1n });
      }
      expect(await store.rows(cohorts)).toEqual([expect.objectContaining({ cohortId: Number(LAST), raised: 5n })]);
      expect(await store.rows(cohortInvestors)).toEqual([expect.objectContaining({ cohortId: Number(LAST), invested: 5n })]);
      expect(logged).toHaveBeenCalledTimes(2 * tooLarge.length);
    });

    test("a community, named by a contract that nobody registered", async () => {
      await request(1n, { communityId: LAST + 1n });
      await chain.send("TreasuryPolicyGuard:TreasuryUnpaused", { communityId: LAST + 1n, by: ALICE });
      expect(await store.rows(requests)).toEqual([]);
      // Nobody registered either contract: both leave the usual alert, and the community they name is never read (SHI-359)
      expect(logged).not.toHaveBeenCalled();
      expect(await store.rows(unmappedEmitterAlerts)).toHaveLength(2);
    });
  });

  describe("a failure that can pass stops the indexer, as before", () => {
    test.each([
      ["a node that does not answer", -32603, "Internal error"],
      ["a rate limit", -32005, "rate limit exceeded"],
    ])("%s, and the event is complete when it is read again", async (_case, code, message) => {
      await chain.register("draftsManager");
      fail(code, message);
      await expect(chain.send("DraftsManager:DraftCreated", { draftId: 1n, communityId: 1n, requestId: 1n, author: ALICE, actionsHash: BYTES32, versionCID: "v" })).rejects.toThrow(message);
      expect(await store.rows(drafts)).toEqual([]);
      readContract.mockResolvedValue([1n, 1n, ALICE, [], { targets: ["0xb1"], values: [], calldatas: [] }]);
      await chain.replay();
      expect(await store.rows(drafts)).toEqual([expect.objectContaining({ targets: ["0xb1"] })]);
      expect(logged).not.toHaveBeenCalled();
    });
  });

  describe("a hostile module of community 2 does not change community 1", () => {
    beforeEach(async () => {
      await chain.register("requestHub");
      await request(1n, { title: "real" });
    });
    const steal = async () => {
      await request(1n, { title: "fake", emitter: HOSTILE });
      await closeRequest(1n, HOSTILE);
    };
    const untouched = async () => {
      expect((await store.rows(requests)).filter((row) => row.communityId === 1)).toEqual([expect.objectContaining({ cid: "ipfs://real", status: "OPEN_DEBATE" })]);
    };

    test("naming community 1 in its events", async () => {
      await chain.register("requestHub", 2n, HOSTILE);
      await steal();
      await untouched();
    });

    test("naming community 1 after community 2 replaced it", async () => {
      await chain.register("requestHub", 2n, HOSTILE);
      await chain.register("requestHub", 2n, "0x00000000000000000000000000000000000000ef", HOSTILE);
      await steal();
      await untouched();
      expect(await store.rows(unmappedEmitterAlerts)).toHaveLength(2);
    });

    test("naming community 1 before it is registered, as a reindex sees it", async () => {
      await steal();
      await untouched();
    });

    test("naming a community that has no module yet, once the registry gives it one", async () => {
      await request(5n, { title: "fake", communityId: 3n, emitter: HOSTILE });
      const REAL = "0x00000000000000000000000000000000000000ab";
      await chain.register("requestHub", 3n, REAL);
      await request(1n, { title: "real 3", communityId: 3n, emitter: REAL });
      await closeRequest(1n, HOSTILE);
      await request(1n, { title: "fake", communityId: 3n, emitter: HOSTILE });
      expect(await store.rows(requests)).toContainEqual(expect.objectContaining({ communityId: 3, cid: "ipfs://real 3", status: "OPEN_DEBATE" }));
    });

    test("naming a community before it is registered in its own", async () => {
      await request(5n, { communityId: 3n, emitter: HOSTILE });
      await chain.register("requestHub", 2n, HOSTILE);
      await request(6n, { communityId: 3n, emitter: HOSTILE });
      await untouched();
      expect((await requestsOf()).slice(1)).toEqual([
        [2, 5, "ipfs://t"], // what it said before its registration is read at the registration, for its own community (SHI-359)
        [2, 6, "ipfs://t"],
      ]);
    });

    test("registering the module of community 1, and then replacing it", async () => {
      await chain.register("requestHub", 2n, MODULE);
      await request(2n, { title: "second" });
      await chain.register("requestHub", 2n, HOSTILE, MODULE);
      await request(3n, { title: "third" });
      await closeRequest(3n);
      expect(await requestsOf()).toEqual([
        [1, 1, "ipfs://real"],
        [1, 2, "ipfs://second"],
        [1, 3, "ipfs://third"],
      ]);
      expect(await store.rows(emitterMappingActive)).toContainEqual(expect.objectContaining({ emitterAddress: MODULE, communityId: 1 }));
    });

    test("registering the Safe of community 1", async () => {
      const SAFE = "0x00000000000000000000000000000000000000dd";
      getCode.mockResolvedValue("0x60");
      getStorageAt.mockResolvedValue(`0x${"0".repeat(64)}`);
      readContract.mockImplementation(async ({ functionName }: any) => (functionName === "getOwners" ? [ALICE] : functionName === "getThreshold" ? 1n : [[], ZERO]));
      await chain.register("treasuryVault", 1n, SAFE);
      await chain.register("treasuryVault", 2n, SAFE);
      expect(await store.rows(treasurySafeAddresses)).toEqual([{ safe: SAFE, communityId: 1 }]);
    });

    test("sending parameters as if it was the ParamController", async () => {
      readContract.mockImplementation(async ({ functionName }: any) => (functionName === "paramController" ? REAL_PARAMS : null));
      await chain.register("paramController", 2n, HOSTILE);
      const set = (emitter: string) => chain.send("ParamController:UintParamSet", { communityId: 1n, key: BYTES32, value: 5n }, { emitter });
      await set(HOSTILE);
      expect(await store.rows(paramChanges)).toEqual([]);
      await set(REAL_PARAMS);
      expect(await store.rows(paramChanges)).toEqual([expect.objectContaining({ communityId: 1, value: "5" })]);
    });
  });

  test("a module that was replaced is not active again when its events are indexed twice", async () => {
    const NEXT = "0x00000000000000000000000000000000000000ef";
    await chain.register("requestHub");
    await chain.register("requestHub", 1n, NEXT, MODULE);
    const active = await store.rows(emitterMappingActive);
    expect(active).toEqual([expect.objectContaining({ emitterAddress: NEXT, communityId: 1 })]);
    await chain.replay();
    expect(await store.rows(emitterMappingActive)).toEqual(active);
  });

  test("a module registered again with the same address keeps its events when they are indexed twice", async () => {
    await chain.register("governor");
    await chain.register("governor", 1n, MODULE, MODULE);
    const windows = await store.rows(emitterMappingWindows);
    await chain.replay();
    expect(await store.rows(emitterMappingWindows)).toEqual(windows);
    // This event does not name its community: only the window gives it
    await chain.send("ShiftGovernor:ProposalCreated", { proposalId: 1n, proposer: ALICE, targets: [], values: [], signatures: [], calldatas: [], voteStart: 1n, voteEnd: 2n, description: "d" });
    expect(await store.rows(proposals)).toEqual([expect.objectContaining({ communityId: 1 })]);
    expect(await store.rows(unmappedEmitterAlerts)).toEqual([]);
  });

  describe("an event that two modules have reaches the handlers of both", () => {
    const both = async (event: string, args: Record<string, unknown>) => {
      for (const contract of ["Marketplace", "CohortRegistry"]) await chain.send(`${contract}:${event}`, args);
    };

    test("only the one of its module uses it, and the other says nothing", async () => {
      const APPROVAL = "0x00000000000000000000000000000000000000b1";
      await chain.register("cohortRegistry");
      readContract.mockImplementation(async ({ functionName }: any) => (functionName === "cohortRegistry" ? MODULE : expect.unreachable()));
      await both("InvestorApprovalSet", { investorApproval: APPROVAL });
      await both("RevenueRouterUpdated", { oldRouter: ZERO, newRouter: ALICE });
      await both("Paused", { account: ALICE });
      expect(await store.rows(investorApprovalContracts)).toEqual([{ address: APPROVAL, communityId: 1 }]);
      expect(await store.rows(marketplaceConfig)).toEqual([]);
      expect(await store.rows(modulePauseState)).toHaveLength(1);
      expect(await store.rows(unmappedEmitterAlerts)).toEqual([]);
      expect(logged).not.toHaveBeenCalled();
      expect(console.warn).not.toHaveBeenCalled();
    });

    test("an event of one module from a contract registered as another is not used, and leaves the alert", async () => {
      await chain.register("cohortRegistry");
      await request(1n);
      expect(await store.rows(requests)).toEqual([]);
      expect(await store.rows(unmappedEmitterAlerts)).toHaveLength(1);
    });
  });

  test("a real module that speaks before it is registered keeps its events", async () => {
    await request(1n);
    await closeRequest(1n);
    await chain.register("requestHub");
    await request(2n);
    expect(await requestsOf()).toEqual([
      [1, 1, "ipfs://t"],
      [1, 2, "ipfs://t"],
    ]);
  });

  test("a real module that was replaced keeps its events", async () => {
    await chain.register("requestHub");
    await request(1n);
    await chain.register("requestHub", 1n, "0x00000000000000000000000000000000000000ab", MODULE);
    await request(2n);
    await closeRequest(2n);
    expect(await requestsOf()).toHaveLength(2);
    expect(logged).not.toHaveBeenCalled();
  });
});
