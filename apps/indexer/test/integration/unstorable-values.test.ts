import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, keccak256, stringToHex, toHex, type Abi, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  comments,
  credentials,
  drafts,
  engagements,
  investorApprovalContracts,
  investorApprovals,
  positions,
  proposals,
  requests,
  workOfferEvents,
  workOffers,
} from "../../ponder.schema";
import { emit } from "../support/ponder-stub";
import { createRealStore } from "../support/real-store";

import "../../src/economy/investor-approval-handlers";
import "../../src/index";
import "../../src/membership/member-handlers";
import "../../src/positions/position-handlers";
import "../../src/work-offers/offer-handlers";

// Values that Solidity accepts and Postgres refuses (SHI-350), sent as real logs through the handlers into the two stores
// of Ponder. One failed write stops the indexer for every community, and it reads the same event again after a restart.

const MODULE = "0x00000000000000000000000000000000000000aa";
const ZERO = "0x0000000000000000000000000000000000000000";
const ALICE = "0x00000000000000000000000000000000000000a1";
const BYTES32 = `0x${"11".repeat(32)}` as const;
const UINT256_MAX = 2n ** 256n - 1n;
const UINT64_MAX = 2n ** 64n - 1n;
const INTEGER_MAX = 2_147_483_647;
const LAST_DATE = new Date("9999-12-31T23:59:59.999Z");

let store: Awaited<ReturnType<typeof createRealStore>>;
const readContract = vi.fn();

beforeEach(async () => {
  store = await createRealStore();
  readContract.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await store.close().catch(() => {}); // PGlite cannot close after some errors
});

/** The event as Ponder gives it: encoded the way a contract does, then decoded. `raw` replaces texts with any bytes. */
const logOf = (contract: string, eventName: string, args: Record<string, unknown>, raw = false) => {
  const abi = JSON.parse(readFileSync(join(__dirname, `../../abis/${contract}.json`), "utf8")).abi as Abi;
  const inputs = (abi.find((item) => item.type === "event" && item.name === eventName) as any).inputs as any[];
  const inData = inputs.filter((input) => !input.indexed);
  const topics = encodeEventTopics({ abi, eventName, args } as any) as [Hex, ...Hex[]];
  const data = encodeAbiParameters(
    inData.map((input) => (raw && input.type === "string" ? { ...input, type: "bytes" } : input)),
    inData.map((input) => args[input.name]),
  );
  return { data, topics, args: decodeEventLog({ abi, data, topics }).args };
};

describe.each(["realtime", "historical"] as const)("%s", (mode) => {
  let block: number;
  let sent: Array<[string, any]>;
  beforeEach(() => {
    block = 100;
    sent = [];
  });

  const deliver = async (name: string, event: any) => {
    await emit(name, event, { db: store[mode], network: { chainId: 31337 }, client: { readContract } });
    if (mode === "historical") await store.historical.flush();
  };
  const send = async (name: string, args: Record<string, unknown>, raw = false) => {
    const [contract, eventName] = name.split(":") as [string, string];
    block += 1;
    const { args: decoded, data, topics } = logOf(contract, eventName, args, raw);
    const event = {
      name: eventName,
      args: decoded,
      log: { address: MODULE, logIndex: 0, data, topics },
      block: { number: BigInt(block), timestamp: 1_700_000_000n + BigInt(block) },
      transaction: { hash: toHex(block, { size: 32 }), from: ALICE },
    };
    sent.push([name, event]);
    await deliver(name, event);
  };

  /** The registry gives the module its role in community 1, as `setModuleAddress` does. */
  const register = (name: string) =>
    send("CommunityRegistry:ModuleAddressUpdated", {
      communityId: 1n,
      moduleKey: keccak256(stringToHex(name)),
      oldAddress: ZERO,
      newAddress: MODULE,
      updatedBy: ALICE,
    });

  const request = (over: Record<string, unknown> = {}, raw = false) =>
    send("RequestHub:RequestCreated", { requestId: 1n, communityId: 1n, author: ALICE, title: "t", cid: "ipfs://a", tags: [], ...over }, raw);

  const issueCredential = () =>
    send("CredentialManager:CredentialIssued", { appId: 1n, tokenId: 1n, applicant: ALICE, courseId: BYTES32, communityId: 1n });
  const revokeCredential = (reason: string) =>
    send("CredentialManager:CredentialRevoked", {
      tokenId: 1n,
      courseId: BYTES32,
      applicant: ALICE,
      metadata: encodeAbiParameters([{ type: "bytes32" }, { type: "bytes" }], [BYTES32, stringToHex(reason)]),
    });

  describe("null character", () => {
    test("in a text and in a list of texts", async () => {
      await request({ cid: "ipfs://a\u0000b", tags: ["x\u0000y", "\u0000"] });
      expect(await store.rows(requests)).toEqual([expect.objectContaining({ cid: "ipfs://ab", tags: ["xy", ""] })]);
    });

    test("in the evidence of a work", async () => {
      await register("engagementsManager");
      await send("Engagements:EngagementSubmitted", { engagementId: 1n, typeId: 1n, participant: ALICE, evidenceCID: "\u0000ipfs://work\u0000" });
      expect(await store.rows(engagements)).toEqual([expect.objectContaining({ evidenceManifestCid: "ipfs://work" })]);
    });

    test("inside a struct", async () => {
      await register("workOffers");
      await send("WorkOffers:OfferPublished", {
        offerId: 1n,
        funder: ALICE,
        actionTypeId: 7n,
        terms: {
          funder: ALICE,
          fromTreasury: false,
          actionTypeId: 7n,
          currency: MODULE,
          amount: 5n,
          deliveryPeriod: 1,
          reviewPeriod: 1,
          engagements: MODULE,
          arbitrator: MODULE,
          arbitratorExtraData: "0x",
          descriptionURI: "ipfs://a\u0000b",
        },
        chosenWorker: ZERO,
      });
      expect(await store.rows(workOffers)).toEqual([expect.objectContaining({ descriptionUri: "ipfs://ab" })]);
      expect(await store.rows(workOfferEvents)).toEqual([expect.objectContaining({ uri: "ipfs://ab" })]);
    });

    test("in bytes that a handler decodes to text", async () => {
      await issueCredential();
      await revokeCredential("plagia\u0000rism");
      expect(await store.rows(credentials)).toEqual([expect.objectContaining({ status: "revoked", revocationReason: "plagiarism" })]);
    });

    test("in a text read from a contract", async () => {
      readContract.mockResolvedValue({ actions: { targets: ["a\u0000b"], values: [1n], calldatas: ["\u0000"], actionsHash: "c\u0000d" } });
      await send("DraftsManager:DraftCreated", { draftId: 1n, communityId: 1n, requestId: 1n, author: ALICE, actionsHash: BYTES32, versionCID: "ipfs://v" });
      expect(await store.rows(drafts)).toEqual([expect.objectContaining({ targets: ["ab"], calldatas: [""], actionsHash: "cd" })]);
    });
  });

  test("the hash of a proposal is the one the Governor has, whatever bytes the description holds", async () => {
    await register("governor");
    const propose = (proposalId: bigint, description: string, raw = false) =>
      send(
        "ShiftGovernor:ProposalCreated",
        { proposalId, proposer: ALICE, targets: [], values: [], signatures: [], calldatas: [], voteStart: 1n, voteEnd: 2n, description },
        raw,
      );
    await propose(1n, "pay\u0000 Ana");
    await propose(2n, "0xff", true);
    await propose(3n, "0x12"); // a text that looks like hex
    const rows = (await store.rows(proposals)).sort((a, b) => Number(a.proposalId) - Number(b.proposalId));
    expect(rows.map((row) => [row.descriptionCid, row.descriptionHash])).toEqual([
      ["pay Ana", keccak256(stringToHex("pay\u0000 Ana"))],
      ["\ufffd", keccak256("0xff")],
      ["0x12", keccak256(stringToHex("0x12"))],
    ]);
  });

  describe("other texts", () => {
    test("a very long one is stored whole: only keys are indexed, and no key holds a text of an event", async () => {
      const long = Array.from({ length: 4_000 }, (_, i) => keccak256(toHex(i))).join("");
      await request({ cid: long, tags: [long] });
      expect(await store.rows(requests)).toEqual([expect.objectContaining({ cid: long, tags: [long] })]);
    });

    test("invalid UTF-8 and unpaired surrogates reach the handler as the replacement character", async () => {
      // 0xff never appears in UTF-8; ed a0 80 is the surrogate U+D800
      await request({ title: "0x", cid: "0x61ff62" }, true);
      await send("RequestHub:CommentPosted", { requestId: 1n, commentId: 1n, author: ALICE, cid: "0x61eda08062", parentCommentId: 0n }, true);
      expect(await store.rows(requests)).toEqual([expect.objectContaining({ cid: "a\ufffdb" })]);
      expect(await store.rows(comments)).toEqual([expect.objectContaining({ cid: "a\ufffd\ufffd\ufffdb" })]);
    });
  });

  describe("number out of range", () => {
    test("an integer is stored as the largest one, and later events still find the row", async () => {
      await request({ requestId: UINT256_MAX });
      await send("RequestHub:RequestStatusChanged", { requestId: UINT256_MAX, newStatus: 1, moderator: ALICE });
      expect(await store.rows(requests)).toEqual([expect.objectContaining({ requestId: INTEGER_MAX, status: "FROZEN" })]);
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("RequestHub:RequestCreated"), expect.anything());
    });

    test.each([
      ["beyond the last date of JavaScript", UINT64_MAX],
      ["in the year 10000, which Postgres does not read", 253_402_300_800n],
    ])("a date %s is stored as the last day of 9999", async (_case, endedAt) => {
      await register("positionManager");
      await send("PositionManager:PositionAppointed", { holder: ALICE, roleTypeId: BYTES32, positionTokenId: 1n });
      await send("PositionManager:PositionClosed", { positionTokenId: 1n, holder: ALICE, outcome: 0, endedAt, roleTokenId: 0n });
      expect(await store.rows(positions)).toEqual([expect.objectContaining({ status: "closed", closedAt: LAST_DATE })]);
    });

    test("a sum longer than 78 digits is stored as the largest one", async () => {
      await store[mode].insert(investorApprovalContracts).values({ address: MODULE, communityId: 1 });
      const approve = () => send("InvestorApproval:Approved", { cohortId: 1n, kind: 0, target: ALICE, investor: ALICE, weight: UINT256_MAX });
      for (let i = 0; i < 9; i += 1) await approve();
      expect(await store.rows(investorApprovals)).toEqual([expect.objectContaining({ weight: 10n ** 78n - 1n, approvers: 9 })]);
    });
  });

  test("the same events twice give the same rows", async () => {
    await request({ requestId: UINT256_MAX, cid: "ipfs://a\u0000b", tags: ["x\u0000y"] });
    await issueCredential();
    await revokeCredential("plagia\u0000rism");
    const all = async () => [await store.rows(requests), await store.rows(credentials)];
    const once = await all();
    for (const [name, event] of sent) await deliver(name, event);
    expect(once.map((rows) => rows.length)).toEqual([1, 1]);
    expect(await all()).toEqual(once);
  });
});
