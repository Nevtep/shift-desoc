import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeFunctionResult, encodeFunctionResult, getAddress, keccak256, toBytes, ContractFunctionRevertedError, type Abi } from "viem";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { emitterMappingActive, unmappedEmitterAlerts, workOfferEvents, workOffers } from "../../ponder.schema";
import { contractModuleKeyAllowlists } from "../../src/discovery/module-key-allowlists";
import { normalizeModuleKey } from "../../src/discovery/module-keys";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";
import { emit } from "../support/ponder-stub";
import { get } from "../support/route-client";

import "../../src/economy/module-pause-handlers";
import "../../src/work-offers/offer-handlers";

const abi = JSON.parse(readFileSync(join(__dirname, "../../abis/WorkOffers.json"), "utf8")).abi as Abi;

const address = (tag: string, n: number) => `0x${tag}${n.toString(16).padStart(40 - tag.length, "0")}`;
const MODULE = address("0ff", 1);
const MODULE_2 = address("0ff", 2);
const OTHER_MODULE = address("0ff", 3);
const SAFE = address("5afe", 1);
const ANA = getAddress(address("aa", 1)); // member who funds
const BEN = getAddress(address("bb", 2)); // worker
const CAL = getAddress(address("cc", 3)); // another worker
const OFFICER = getAddress(address("dd", 4)); // holds the position that manages treasury offers
const KEEPER = getAddress(address("ee", 5)); // anyone
const TOKEN = address("70", 1);
const ENGAGEMENTS = address("e9", 1);
const ARBITRATOR = address("a4", 1);
const ZERO = address("", 0);
const low = (value: string) => value.toLowerCase();

const LIST = "/communities/:communityId/work-offers";
const DETAIL = "/communities/:communityId/work-offers/:moduleAddress/:offerId";
const TASKS = "/communities/:communityId/work-tasks/:account";

const CLOSING = { ACCEPTED: 0, SILENCE: 1, RULING: 2, ARBITRATOR_SILENT: 3, CANCELLED: 4 };

let db: any;
let log: number;
let sent: Array<[string, any]>;
/** What `getOffer` and `communityId` answer on chain, by module. */
let onchain: Record<string, { worker: string; engagementsBefore: bigint; communityId?: bigint }>;
const readContract = vi.fn();
const context = () => ({ db, network: { chainId: 31337 }, client: { readContract } });

const terms = (over: Record<string, unknown> = {}) => ({
  funder: ANA,
  fromTreasury: false,
  actionTypeId: 7n,
  currency: TOKEN,
  amount: 250_000_000n,
  deliveryPeriod: 864_000,
  reviewPeriod: 604_800,
  engagements: ENGAGEMENTS,
  arbitrator: ARBITRATOR,
  arbitratorExtraData: "0x01",
  descriptionURI: "ipfs://task",
  ...over,
});

/** Sends an event the way the module emits it; the block grows with every one. */
const send = async (name: string, args: Record<string, unknown>, emitter = MODULE) => {
  log += 1;
  const event = fakeEvent(args, { emitter, logIndex: log, block: 100 + log, ts: 1_700_000_000 + log, tx: `0x${log.toString(16).padStart(64, "0")}` });
  sent.push([`WorkOffers:${name}`, event]);
  await emit(`WorkOffers:${name}`, event, context());
  return event;
};

const publish = (offerId: bigint, over: Record<string, unknown> = {}, chosenWorker = ZERO, emitter = MODULE) => {
  const t = terms(over);
  return send("OfferPublished", { offerId, funder: t.funder, actionTypeId: t.actionTypeId, terms: t, chosenWorker }, emitter);
};
const take = (offerId: bigint, worker = BEN, emitter = MODULE, engagementsBefore = 40n) => {
  onchain[emitter] = { ...onchain[emitter], worker, engagementsBefore };
  return send("OfferTaken", { offerId, worker, deadline: 1_700_864_000n }, emitter);
};
const deliver = (offerId: bigint, worker = BEN, engagementId = 41n, emitter = MODULE) =>
  send("OfferDelivered", { offerId, worker, engagementId }, emitter);
const review = (offerId: bigint, approved: boolean, emitter = MODULE) =>
  send("ReviewStarted", { offerId, by: KEEPER, approved, reviewEnds: 1_700_604_800n }, emitter);
const dispute = async (offerId: bigint, by: string, disputeId = 9n, emitter = MODULE) => {
  await send("OfferDisputed", { offerId, disputeId, by }, emitter);
  await send("Evidence", { _arbitrator: ARBITRATOR, _evidenceGroupID: offerId, _party: by, _evidence: "ipfs://why" }, emitter);
};
const rule = async (offerId: bigint, ruling: bigint, forWorker: boolean, disputeId = 9n, emitter = MODULE) => {
  await send("Ruling", { _arbitrator: ARBITRATOR, _disputeID: disputeId, _ruling: ruling }, emitter);
  await send("OfferRuled", { offerId, disputeId, forWorker }, emitter);
};
const close = (offerId: bigint, how: number, to: string, by = KEEPER, emitter = MODULE) =>
  send("OfferClosed", { offerId, how, to, amount: 250_000_000n, by }, emitter);

const row = (offerId = 1n, module = MODULE) => db.__rows(workOffers).find((r: any) => r.offerId === offerId && r.moduleAddress === module);
const history = (offerId = 1n, module = MODULE) =>
  db.__rows(workOfferEvents).filter((r: any) => r.offerId === offerId && r.moduleAddress === module);
const kinds = (offerId = 1n, module = MODULE) => history(offerId, module).map((r: any) => r.kind);
const blocked = (offerId = 1n) => JSON.parse(row(offerId).cannotTakeAgain).map(({ account, reason }: any) => [account, reason]);

beforeEach(() => {
  db = createFakeDb();
  db.__seedWindow({ emitterAddress: MODULE, communityId: 1, moduleKey: "WORK_OFFERS" });
  log = 0;
  sent = [];
  onchain = {};
  readContract.mockReset();
  // Encoded with the contract's ABI and decoded with the handler's, so a struct that drifted would fail here
  readContract.mockImplementation(async ({ address: module, functionName, abi: handlerAbi }: any) => {
    const state = onchain[low(module)]!;
    const result =
      functionName === "communityId"
        ? state.communityId
        : {
            terms: terms(),
            status: 2,
            chosenWorker: ZERO,
            worker: state.worker,
            deadline: 1n,
            engagementsBefore: state.engagementsBefore,
            engagementId: 0n,
            approved: false,
            reviewEnds: 0n,
            disputedAt: 0n,
            disputeId: 0n,
          };
    const data = encodeFunctionResult({ abi, functionName, result } as any);
    return decodeFunctionResult({ abi: handlerAbi, functionName, data } as any);
  });
});

describe("discovery", () => {
  test("the registry key and the plain name are the WorkOffers module", () => {
    for (const key of [keccak256(toBytes("workOffers")), "workOffers", "WORK_OFFERS"]) expect(normalizeModuleKey(key)).toBe("WORK_OFFERS");
    expect(contractModuleKeyAllowlists.WorkOffers).toEqual(["WORK_OFFERS"]);
  });

  test("the indexer listens to WorkOffers on every module the registry announces", () => {
    expect(readFileSync(join(__dirname, "../../ponder.config.ts"), "utf8")).toContain('WorkOffers: makeFactoryContract("WorkOffers.json")');
  });

  test("an unregistered contract projects nothing and leaves an alert", async () => {
    await publish(1n, {}, ZERO, OTHER_MODULE);
    expect(db.__rows(workOffers)).toEqual([]);
    expect(db.__rows(unmappedEmitterAlerts)).toHaveLength(1);
  });
});

describe("publishing and choosing", () => {
  test("a member's offer keeps every term", async () => {
    await publish(1n);
    expect(row()).toMatchObject({
      communityId: 1,
      moduleAddress: MODULE,
      offerId: 1n,
      status: "OPEN",
      funder: low(ANA),
      fromTreasury: false,
      actionTypeId: 7n,
      currency: TOKEN,
      amount: 250_000_000n,
      deliveryPeriod: 864_000n,
      reviewPeriod: 604_800n,
      engagementsAddress: ENGAGEMENTS,
      arbitrator: ARBITRATOR,
      arbitratorExtraData: "0x01",
      descriptionUri: "ipfs://task",
      chosenWorker: null,
      worker: null,
      cannotTakeAgain: "[]",
    });
    expect(history()).toEqual([expect.objectContaining({ kind: "published", status: "OPEN", by: low(ANA), amount: 250_000_000n, worker: null })]);
  });

  test("a treasury offer for one person; the choice can be changed and removed", async () => {
    await publish(1n, { funder: SAFE, fromTreasury: true }, BEN);
    expect(row()).toMatchObject({ funder: SAFE, fromTreasury: true, chosenWorker: low(BEN) });
    await send("WorkerChosen", { offerId: 1n, worker: CAL, by: OFFICER });
    expect(row()).toMatchObject({ chosenWorker: low(CAL), status: "OPEN" });
    await send("WorkerChosen", { offerId: 1n, worker: ZERO, by: OFFICER });
    expect(row().chosenWorker).toBeNull();
    expect(history().slice(1)).toEqual([
      expect.objectContaining({ kind: "worker_chosen", worker: low(CAL), by: low(OFFICER) }),
      expect.objectContaining({ kind: "worker_chosen", worker: null, by: low(OFFICER) }),
    ]);
  });

  test("a description with a null character, which Postgres refuses, does not stop the indexer", async () => {
    await publish(1n, { descriptionURI: "ipfs://a\u0000b" });
    expect(row().descriptionUri).toBe("ipfs://ab");
  });
});

describe("whole lives of an offer", () => {
  beforeEach(async () => {
    await publish(1n);
    await take(1n);
  });

  test("taking records the worker, the deadline and the last engagement before it", async () => {
    expect(row()).toMatchObject({ status: "TAKEN", worker: low(BEN), deadline: 1_700_864_000n, engagementsBefore: 40n });
    expect(readContract).toHaveBeenCalledWith(expect.objectContaining({ address: MODULE, functionName: "getOffer", args: [1n] }));
  });

  test("paid by silence", async () => {
    await deliver(1n);
    expect(row()).toMatchObject({ status: "DELIVERED", engagementId: 41n, juryApproved: null });
    await review(1n, true);
    expect(row()).toMatchObject({ status: "REVIEW", juryApproved: true, reviewEnds: 1_700_604_800n });
    const closed = await close(1n, CLOSING.SILENCE, BEN);
    expect(row()).toMatchObject({
      status: "PAID",
      closedHow: "SILENCE",
      closedBy: low(KEEPER),
      paidTo: low(BEN),
      paidAmount: 250_000_000n,
      closedTxHash: closed.transaction.hash,
      closedAt: new Date(Number(closed.block.timestamp) * 1000),
      worker: low(BEN),
    });
    expect(kinds()).toEqual(["published", "taken", "delivered", "review_started", "closed"]);
    expect(history().map((h: any) => h.status)).toEqual(["OPEN", "TAKEN", "DELIVERED", "REVIEW", "PAID"]);
  });

  test("accepted by the funder", async () => {
    await deliver(1n);
    await review(1n, true);
    await close(1n, CLOSING.ACCEPTED, BEN, ANA);
    expect(row()).toMatchObject({ status: "PAID", closedHow: "ACCEPTED", closedBy: low(ANA) });
  });

  // [ruling, for the worker, status once ruled, status once settled]
  test.each([
    [1n, true, "RULED_WORKER", "PAID", BEN],
    [2n, false, "RULED_FUNDER", "REFUNDED", ANA],
    [0n, true, "RULED_WORKER", "PAID", BEN], // refused to rule: the jury's approval stands
  ])("objected, ruling %s", async (ruling, forWorker, ruled, settled, to) => {
    await deliver(1n);
    await review(1n, true);
    await dispute(1n, ANA);
    const opened = sent.find(([name]) => name === "WorkOffers:OfferDisputed")![1];
    expect(row()).toMatchObject({ status: "DISPUTED", disputeId: 9n, disputedBy: low(ANA), disputedAt: opened.block.timestamp });
    expect(history().at(-1)).toMatchObject({ kind: "evidence", by: low(ANA), uri: "ipfs://why", status: "DISPUTED" });
    await send("Evidence", { _arbitrator: ARBITRATOR, _evidenceGroupID: 1n, _party: BEN, _evidence: "ipfs://reply" });
    await rule(1n, ruling, forWorker);
    expect(row()).toMatchObject({ status: ruled, ruling, ruledForWorker: forWorker });
    expect(history().at(-1)).toMatchObject({ kind: "ruled", by: ARBITRATOR, ruling, forWorker, disputeId: 9n });
    await close(1n, CLOSING.RULING, to);
    expect(row()).toMatchObject({ status: settled, closedHow: "RULING", paidTo: low(to) });
    expect(kinds()).toEqual(["published", "taken", "delivered", "review_started", "disputed", "evidence", "evidence", "ruled", "closed"]);
  });

  test.each([
    [true, "PAID", BEN, ANA],
    [false, "REFUNDED", ANA, BEN],
  ])("a silent arbitrator leaves the jury's decision (approved: %s)", async (approved, settled, to, disputer) => {
    await deliver(1n);
    await review(1n, approved);
    await dispute(1n, disputer);
    await close(1n, CLOSING.ARBITRATOR_SILENT, to);
    expect(row()).toMatchObject({ status: settled, closedHow: "ARBITRATOR_SILENT", ruling: null, ruledForWorker: null });
  });

  test("rejected, disputed by the worker and paid by the ruling", async () => {
    await deliver(1n);
    await review(1n, false);
    expect(row()).toMatchObject({ status: "REJECTED", juryApproved: false, reviewEnds: 1_700_604_800n });
    await dispute(1n, BEN);
    expect(row()).toMatchObject({ status: "DISPUTED", disputedBy: low(BEN), juryApproved: false });
    await rule(1n, 1n, true);
    await close(1n, CLOSING.RULING, BEN);
    expect(row()).toMatchObject({ status: "PAID", paidTo: low(BEN) });
  });

  test("rejected, reopened and taken by another person, who is paid", async () => {
    await deliver(1n);
    await review(1n, false);
    await send("OfferReopened", { offerId: 1n, worker: BEN, by: KEEPER });
    expect(row()).toMatchObject({ status: "OPEN", worker: null, deadline: null, engagementsBefore: null, engagementId: null, juryApproved: null, reviewEnds: null });
    expect(blocked()).toEqual([[low(BEN), "REJECTED"]]);
    await take(1n, CAL, MODULE, 50n);
    expect(row()).toMatchObject({ status: "TAKEN", worker: low(CAL), engagementsBefore: 50n });
    await deliver(1n, CAL, 51n);
    await review(1n, true);
    await close(1n, CLOSING.SILENCE, CAL);
    expect(row()).toMatchObject({ status: "PAID", paidTo: low(CAL), engagementId: 51n });
    expect(history().filter((h: any) => h.kind === "delivered").map((h: any) => [h.worker, h.engagementId])).toEqual([[low(BEN), 41n], [low(CAL), 51n]]);
  });

  test("a missed deadline and a task given back say why each person cannot take it again", async () => {
    await send("OfferReopened", { offerId: 1n, worker: BEN, by: KEEPER });
    await take(1n, CAL);
    const back = await send("OfferGivenBack", { offerId: 1n, worker: CAL });
    expect(row()).toMatchObject({ status: "OPEN", worker: null, deadline: null });
    expect(blocked()).toEqual([[low(BEN), "MISSED_DEADLINE"], [low(CAL), "GAVE_BACK"]]);
    expect(JSON.parse(row().cannotTakeAgain)[1].at).toBe(new Date(Number(back.block.timestamp) * 1000).toISOString());
    expect(history().at(-1)).toMatchObject({ kind: "given_back", by: low(CAL), worker: low(CAL) });
    // Choosing someone clears only that person
    await send("WorkerChosen", { offerId: 1n, worker: BEN, by: ANA });
    expect(blocked()).toEqual([[low(CAL), "GAVE_BACK"]]);
  });

  test("cancelled while open, and after a missed deadline", async () => {
    await publish(2n);
    await close(2n, CLOSING.CANCELLED, ANA, ANA);
    expect(row(2n)).toMatchObject({ status: "REFUNDED", closedHow: "CANCELLED", paidTo: low(ANA) });
    await close(1n, CLOSING.CANCELLED, ANA, ANA);
    expect(row()).toMatchObject({ status: "REFUNDED", closedHow: "CANCELLED", worker: low(BEN) });
  });
});

describe("the on-chain read of a taking", () => {
  test("is left out when that block ended with another worker", async () => {
    await publish(1n);
    onchain[MODULE] = { worker: CAL, engagementsBefore: 99n };
    await send("OfferTaken", { offerId: 1n, worker: BEN, deadline: 5n });
    expect(row()).toMatchObject({ status: "TAKEN", worker: low(BEN), engagementsBefore: null });
  });

  test("a contract that refuses to answer does not stop the indexer; a failing node does, so Ponder retries", async () => {
    await publish(1n);
    readContract.mockRejectedValueOnce(new ContractFunctionRevertedError({ abi, functionName: "getOffer" }));
    await send("OfferTaken", { offerId: 1n, worker: BEN, deadline: 5n });
    expect(row()).toMatchObject({ status: "TAKEN", engagementsBefore: null });
    await publish(2n);
    readContract.mockRejectedValueOnce(new Error("node is down"));
    await expect(send("OfferTaken", { offerId: 2n, worker: BEN, deadline: 5n })).rejects.toThrow("node is down");
    expect(row(2n).status).toBe("OPEN");
  });
});

describe("communities and replaced modules", () => {
  test("two communities keep their own offer 1", async () => {
    db.__seedWindow({ emitterAddress: OTHER_MODULE, communityId: 2, moduleKey: "WORK_OFFERS" });
    await publish(1n);
    await publish(1n, { amount: 5n }, ZERO, OTHER_MODULE);
    await take(1n, BEN, OTHER_MODULE);
    expect(row(1n)).toMatchObject({ communityId: 1, status: "OPEN" });
    expect(row(1n, OTHER_MODULE)).toMatchObject({ communityId: 2, status: "TAKEN", amount: 5n });
    const lists = await Promise.all(["1", "2"].map((communityId) => get(LIST, db, { communityId })));
    expect(lists.map((l) => l.body.offers.map((o: any) => o.moduleAddress))).toEqual([[MODULE], [OTHER_MODULE]]);
    expect((await get(DETAIL, db, { communityId: "1", moduleAddress: OTHER_MODULE, offerId: "1" })).status).toBe(404);
  });

  test("the offers of a replaced module stay readable and finish next to the new module's", async () => {
    await publish(1n);
    await take(1n);
    db.__getEmitterWindows(MODULE)[0].activeToBlock = BigInt(100 + log);
    db.__seedWindow({ emitterAddress: MODULE_2, communityId: 1, moduleKey: "WORK_OFFERS", activeFromBlock: BigInt(100 + log) });
    await publish(1n, { amount: 8n }, ZERO, MODULE_2);
    await deliver(1n);
    await review(1n, true);
    await dispute(1n, ANA);
    await rule(1n, 1n, true);
    await close(1n, CLOSING.RULING, BEN);
    await publish(2n); // the old contract still takes money, so it still has to be visible
    expect(row()).toMatchObject({ communityId: 1, status: "PAID" });
    expect(row(1n, MODULE_2)).toMatchObject({ communityId: 1, status: "OPEN", amount: 8n });
    const { body } = await get(LIST, db, { communityId: "1" });
    expect(body.offers.map((o: any) => [o.moduleAddress, o.offerId])).toEqual([[MODULE, "2"], [MODULE_2, "1"], [MODULE, "1"]]);
    expect(db.__rows(unmappedEmitterAlerts)).toEqual([]);
  });

  test("a community that registers another one's module does not take its offers", async () => {
    db.__seedWindow({ emitterAddress: MODULE, communityId: 66, moduleKey: "WORK_OFFERS", activeFromBlock: 50n });
    onchain[MODULE] = { worker: BEN, engagementsBefore: 0n, communityId: 1n };
    await publish(1n);
    expect(row().communityId).toBe(1);
    // Nor does replacing it there close the window it had
    for (const window of db.__getEmitterWindows(MODULE)) window.activeToBlock = 60n;
    await publish(2n);
    expect(row(2n).communityId).toBe(1);
    // The first to register it decides when the contract does not answer
    readContract.mockRejectedValueOnce(new ContractFunctionRevertedError({ abi, functionName: "communityId" }));
    await publish(3n);
    expect(row(3n).communityId).toBe(1);
  });
});

describe("replay", () => {
  test("the same events processed twice, one by one or all again, give the same rows", async () => {
    await publish(1n);
    await take(1n);
    await send("OfferGivenBack", { offerId: 1n, worker: BEN });
    await send("WorkerChosen", { offerId: 1n, worker: BEN, by: ANA });
    await take(1n);
    await deliver(1n);
    await review(1n, false);
    await dispute(1n, BEN);
    await rule(1n, 2n, false);
    await close(1n, CLOSING.RULING, ANA);
    const snapshot = () => structuredClone([db.__rows(workOffers), db.__rows(workOfferEvents)]);
    const before = snapshot();
    expect(before[1]).toHaveLength(11);
    for (const [name, event] of sent) await emit(name, event, context());
    expect(snapshot()).toEqual(before);

    db = createFakeDb();
    db.__seedWindow({ emitterAddress: MODULE, communityId: 1, moduleKey: "WORK_OFFERS" });
    for (const [name, event] of sent) {
      await emit(name, event, context());
      await emit(name, event, context());
    }
    expect(snapshot()).toEqual(before);
  });

  test("events about offers or disputes that were never projected are skipped", async () => {
    await take(5n);
    await rule(5n, 1n, true);
    // Other modules emit the same arbitration events and Ponder delivers them here too
    await send("Evidence", { _arbitrator: ARBITRATOR, _evidenceGroupID: 1n, _party: BEN, _evidence: "x" }, OTHER_MODULE);
    expect(db.__rows(workOffers)).toEqual([]);
    expect(db.__rows(workOfferEvents)).toEqual([]);
  });
});

describe("pause", () => {
  const PAUSABLE = {
    RevenueRouter: "REVENUE_ROUTER",
    TreasuryAdapter: "TREASURY_ADAPTER",
    CohortRegistry: "COHORT_REGISTRY",
    InvestmentCohortManager: "INVESTMENT_COHORT_MANAGER",
    Marketplace: "MARKETPLACE",
    HousingManager: "HOUSING_MANAGER",
    CommerceDisputes: "COMMERCE_DISPUTES",
    StoreCatalog: "STORE_CATALOG",
    WorkOffers: "WORK_OFFERS",
  };
  const pauseState = async () => (await get("/communities/:communityId/module-pause", db, { communityId: "1" })).body;

  describe.each(Object.entries(PAUSABLE))("%s", (contract, moduleKey) => {
    /** What `ModuleAddressUpdated` leaves: the old window closed, the new one open and active. */
    const register = async (newAddress: string, oldAddress?: string) => {
      log += 1;
      const activeFromBlock = BigInt(100 + log);
      if (oldAddress) {
        for (const window of db.__getEmitterWindows(oldAddress)) window.activeToBlock ??= activeFromBlock;
        await db.delete(emitterMappingActive, { emitterAddress: oldAddress });
      }
      db.__seedWindow({ emitterAddress: newAddress, communityId: 1, moduleKey, activeFromBlock });
      const active = { chainId: 31337, communityId: 1, moduleKey, activeFromBlock, activeFromLogIndex: 0, updatedAt: new Date(0) };
      await db.insert(emitterMappingActive).values({ emitterAddress: newAddress, ...active });
    };
    const toggle = (name: "Paused" | "Unpaused", emitter: string) => {
      log += 1;
      return emit(`${contract}:${name}`, fakeEvent({ account: OFFICER }, { emitter, logIndex: log, block: 100 + log }), context());
    };

    beforeEach(async () => {
      db = createFakeDb();
      await register(MODULE);
    });

    test("is projected with its address", async () => {
      await toggle("Paused", MODULE);
      const body = await pauseState();
      expect(body.pausedModules).toEqual([moduleKey]);
      expect(body.items).toEqual([
        expect.objectContaining({ id: `1:${moduleKey}`, communityId: 1, moduleKey, moduleAddress: MODULE, paused: true, by: low(OFFICER) }),
      ]);
      await toggle("Unpaused", MODULE);
      expect((await pauseState()).pausedModules).toEqual([]);
    });

    test("a replacement does not inherit the pause, and has its own", async () => {
      await toggle("Paused", MODULE);
      await register(MODULE_2, MODULE);
      expect(await pauseState()).toMatchObject({ pausedModules: [], items: [] });
      await toggle("Paused", MODULE_2);
      await toggle("Unpaused", MODULE); // the old one no longer counts
      expect((await pauseState()).pausedModules).toEqual([moduleKey]);
    });

    test("a module registered again has the state it was left in meanwhile", async () => {
      await toggle("Paused", MODULE);
      await register(MODULE_2, MODULE);
      await toggle("Unpaused", MODULE);
      await register(MODULE, MODULE_2);
      expect((await pauseState()).pausedModules).toEqual([]);
    });
  });
});

describe("endpoints", () => {
  const ids = (body: any) => body.offers.map((o: any) => o.offerId);
  const list = (query: Record<string, string> = {}, communityId = "1") => get(LIST, db, { communityId }, query);

  beforeEach(async () => {
    await publish(1n);
    await publish(2n, { funder: SAFE, fromTreasury: true, amount: 2n ** 100n });
    await publish(3n);
    await take(2n);
    await take(3n, CAL);
    await deliver(3n, CAL);
  });

  test("the list is newest first, with exact amounts and no internal encoding", async () => {
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body.communityId).toBe(1);
    expect(ids(body)).toEqual(["3", "2", "1"]);
    expect(body.offers[1]).toMatchObject({ amount: (2n ** 100n).toString(), fromTreasury: true, deadline: "1700864000", cannotTakeAgain: [] });
  });

  test("filters by status, funder and worker, alone and together, in any case", async () => {
    expect(ids((await list({ status: "taken" })).body)).toEqual(["2"]);
    expect(ids((await list({ funder: ANA })).body)).toEqual(["3", "1"]);
    expect(ids((await list({ worker: CAL })).body)).toEqual(["3"]);
    expect(ids((await list({ funder: ANA, status: "OPEN" })).body)).toEqual(["1"]);
    expect(ids((await list({ funder: ANA, worker: BEN })).body)).toEqual([]);
    expect(ids((await list({}, "2")).body)).toEqual([]);
  });

  test("pages with limit and offset", async () => {
    expect(ids((await list({ limit: "2" })).body)).toEqual(["3", "2"]);
    expect(ids((await list({ limit: "2", offset: "2" })).body)).toEqual(["1"]);
    expect(ids((await list({ limit: "0", offset: "-4" })).body)).toEqual(["3"]);
    expect(ids((await list({ limit: "many" })).body)).toEqual(["3", "2", "1"]);
  });

  test.each([
    [LIST, { communityId: "x" }, {}, "invalid community id"],
    [LIST, { communityId: "1" }, { status: "EXPIRED" }, "invalid status"],
    [LIST, { communityId: "1" }, { funder: "ana" }, "invalid funder address"],
    [LIST, { communityId: "1" }, { worker: "0x12" }, "invalid worker address"],
    [DETAIL, { communityId: "0", moduleAddress: MODULE, offerId: "1" }, {}, "invalid community id"],
    [DETAIL, { communityId: "1", moduleAddress: "0xzz", offerId: "1" }, {}, "invalid module address"],
    [DETAIL, { communityId: "1", moduleAddress: MODULE, offerId: "-1" }, {}, "invalid offer id"],
    [DETAIL, { communityId: "1", moduleAddress: MODULE, offerId: "1e3" }, {}, "invalid offer id"],
    [TASKS, { communityId: "no", account: BEN }, {}, "invalid community id"],
    [TASKS, { communityId: "1", account: "ben" }, {}, "invalid account address"],
  ])("%s refuses %o %o", async (path, params, query, error) => {
    expect(await get(path, db, params as any, query as any)).toEqual({ status: 400, body: { error } });
  });

  test("the detail carries the history, newest first and in pages", async () => {
    await send("OfferGivenBack", { offerId: 2n, worker: BEN });
    const params = { communityId: "1", moduleAddress: MODULE.toUpperCase().replace("0X", "0x"), offerId: "2" };
    const { status, body } = await get(DETAIL, db, params);
    expect(status).toBe(200);
    expect(body.offer).toMatchObject({ offerId: "2", status: "OPEN", cannotTakeAgain: [{ account: low(BEN), reason: "GAVE_BACK" }] });
    expect(body.history.map((h: any) => h.kind)).toEqual(["given_back", "taken", "published"]);
    expect(body.history[2]).toMatchObject({ amount: (2n ** 100n).toString(), by: SAFE });
    expect((await get(DETAIL, db, params, { limit: "1", offset: "1" })).body.history.map((h: any) => h.kind)).toEqual(["taken"]);
    expect(await get(DETAIL, db, { ...params, offerId: "99" })).toEqual({ status: 404, body: { error: "not found" } });
  });

  test("a person's current task is the one they hold, until they deliver it", async () => {
    const tasks = async (account: string, communityId = "1") => (await get(TASKS, db, { communityId, account })).body;
    expect(await tasks(BEN)).toMatchObject({ communityId: 1, account: low(BEN), tasks: [{ offerId: "2", status: "TAKEN" }] });
    expect((await tasks(CAL)).tasks).toEqual([]); // delivered
    expect((await tasks(BEN, "2")).tasks).toEqual([]);
  });
});
