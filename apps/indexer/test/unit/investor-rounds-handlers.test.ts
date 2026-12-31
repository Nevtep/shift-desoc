import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  cohortInvestments,
  cohortInvestors,
  cohorts,
  investmentRounds,
  investorApprovalContracts,
  investorApprovals,
  marketplaceCurrencies,
  marketplaceOrders,
  roundDisputes,
  roundMilestones,
  storeOffers,
  unmappedEmitterAlerts,
} from "../../ponder.schema";
import { clearInvestmentCurrencyCache } from "../../src/commerce/marketplace-handlers";
import { clearInvestmentTokenCache } from "../../src/economy/investment-token";
import { emit } from "../support/ponder-stub";
import { refusal } from "../support/refusal";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";
import { get } from "../support/route-client";

import "../../src/economy/cohort-handlers";
import "../../src/economy/round-handlers";
import "../../src/economy/investor-approval-handlers";
import "../../src/commerce/marketplace-handlers";
import "../../src/commerce/store-handlers";

const REGISTRY = "0xc0c0000000000000000000000000000000000001";
const MANAGER = "0xc0a0000000000000000000000000000000000002";
const APPROVAL = "0xa990000000000000000000000000000000000003";
const MARKET = "0x3a40000000000000000000000000000000000004";
const CATALOG = "0x5ca7000000000000000000000000000000000005";
const ARBITRATOR = "0xa4b0000000000000000000000000000000000006";
const USDC = "0x0dc0000000000000000000000000000000000007";
const EURC = "0xe0c0000000000000000000000000000000000008";
const ALICE = "0xa11ce00000000000000000000000000000000009";
const BOB = "0xb0b0000000000000000000000000000000000010";
const NEW_ROUTER = "0x4e40000000000000000000000000000000000011";
const ZERO = "0x0000000000000000000000000000000000000000";
const REGISTRY_2 = "0xc0c0000000000000000000000000000000000012";
const APPROVAL_2 = "0xa990000000000000000000000000000000000013";
const MANAGER_2 = "0xc0a0000000000000000000000000000000000014";
const approvalRegistry: Record<string, string> = { [APPROVAL]: REGISTRY, [APPROVAL_2]: REGISTRY_2 };

let db: any;
let client: any;
let log = 0;
const context = () => ({ db, network: { chainId: 84532 }, client });
const at = (emitter: string, ts = 1_700_000_000) => ({ emitter, logIndex: ++log, ts });

const terms = {
  projectId: 5n,
  shareBps: 2000,
  targetRoiBps: 15000,
  targetAmount: 1000n,
  minAmount: 400n,
  deadline: 1_700_100_000n,
  objectionWindow: 86_400n,
  documentHash: "0xd0c",
  trancheBps: [5000, 3000, 2000],
  dueDates: [1_700_200_000n, 1_700_300_000n],
  milestoneHashes: ["0xm1", "0xm2"],
};

const createRound = async () => {
  await emit("CohortRegistry:CohortManagerUpdated", fakeEvent({ oldManager: ZERO, newManager: MANAGER }, at(REGISTRY)), context());
  await emit(
    "CohortRegistry:CohortCreated",
    fakeEvent({ communityId: 1n, cohortId: 1n, projectId: 5n, shareBps: 2000, targetRoiBps: 15000, targetAmount: 1000n, minAmount: 400n, termsHash: "0x7e" }, at(REGISTRY)),
    context()
  );
  await emit("InvestmentCohortManager:RoundCreated", fakeEvent({ cohortId: 1n, termsHash: "0x7e", tranches: 3n, arbitrator: ARBITRATOR }, at(MANAGER)), context());
};

const invest = async (investor: string, amount: bigint, tokenId: bigint) => {
  await emit("CohortRegistry:InvestmentAdded", fakeEvent({ cohortId: 1n, investor, amount, tokenId }, at(REGISTRY)), context());
  await emit("InvestmentCohortManager:Invested", fakeEvent({ cohortId: 1n, investor, tokenId, amount }, at(MANAGER)), context());
};

const cohort = () => db.__rows(cohorts)[0];
const milestone = (tranche: number) => db.__rows(roundMilestones).find((m: any) => m.tranche === tranche);

beforeEach(async () => {
  clearInvestmentTokenCache();
  clearInvestmentCurrencyCache();
  db = createFakeDb();
  client = {
    readContract: vi.fn(async ({ functionName, address }: any) => {
      if (functionName === "getRound") return [terms, ARBITRATOR, 0, false, 0n, 0n];
      if (functionName === "cohortRegistry") return approvalRegistry[address] ?? ZERO;
      if (functionName === "investmentToken" || functionName === "usdc") return USDC;
      if (functionName === "getOrder") return { currency: ZERO };
      if (functionName === "getOffer") return { basePrice: 10n, projectId: 5n, currency: EURC };
      throw new Error(`unexpected read ${functionName}`);
    }),
  };
  for (const [emitterAddress, moduleKey] of [
    [REGISTRY, "COHORT_REGISTRY"],
    [MANAGER, "INVESTMENT_COHORT_MANAGER"],
    [MARKET, "MARKETPLACE"],
    [CATALOG, "STORE_CATALOG"],
  ]) {
    db.__seedWindow({ emitterAddress: emitterAddress!, communityId: 1, moduleKey: moduleKey! });
  }
  await createRound();
});

describe("cohort and round lifecycle", () => {
  test("a created round projects the cohort, its terms read from the manager and one row per milestone", async () => {
    expect(cohort()).toMatchObject({ status: "OPEN", projectId: 5n, shareBps: 2000, manager: MANAGER, reservedBps: 2000, collectingBps: 0 });
    expect(db.__rows(investmentRounds)[0]).toMatchObject({ tranches: 3, trancheBps: "[5000,3000,2000]", deadline: 1_700_100_000n, arbitrator: ARBITRATOR, documentHash: "0xd0c" });
    expect(db.__rows(roundMilestones).map((m: any) => [m.tranche, m.status, m.dueDate, m.milestoneHash])).toEqual([
      [1, "NONE", 1_700_200_000n, "0xm1"],
      [2, "NONE", 1_700_300_000n, "0xm2"],
    ]);
  });

  test("investments raise the cohort once per token and mint one SBT row each", async () => {
    await invest(ALICE, 300n, 11n);
    await invest(ALICE, 100n, 12n);
    await emit("CohortRegistry:InvestmentAdded", fakeEvent({ cohortId: 1n, investor: ALICE, amount: 100n, tokenId: 12n }, at(REGISTRY)), context());
    expect(cohort()).toMatchObject({ raised: 400n, investors: 1 });
    expect(db.__rows(cohortInvestors)[0]).toMatchObject({ invested: 400n, tokenIds: '["11","12"]' });
    expect(db.__rows(cohortInvestors)[0].withdrawn ?? null).toBeNull();
    expect(db.__rows(cohortInvestments).map((i: any) => [i.tokenId, i.amount])).toEqual([["11", 300n], ["12", 100n]]);
  });

  test("close releases tranche 0 to the Safe; the cohort collects on what was released", async () => {
    await invest(ALICE, 500n, 11n);
    await emit("CohortRegistry:RoundClosed", fakeEvent({ cohortId: 1n, raised: 500n, reservedBps: 1000 }, at(REGISTRY)), context());
    await emit("CohortRegistry:ShareReleased", fakeEvent({ cohortId: 1n, amount: 250n, releasedTotal: 250n, collectingBps: 500 }, at(REGISTRY)), context());
    await emit("InvestmentCohortManager:TrancheReleased", fakeEvent({ cohortId: 1n, tranche: 0n, amount: 250n, treasury: "0x5afe" }, at(MANAGER)), context());
    expect(cohort()).toMatchObject({ status: "COLLECTING", raised: 500n, released: 250n, reservedBps: 1000, collectingBps: 500 });
    expect(db.__rows(investmentRounds)[0]).toMatchObject({ releasedTranches: 1, releasedTotal: 250n, treasury: "0x5afe" });
  });

  test("a failed round frees the share and a withdrawal ends the investor's SBTs", async () => {
    await invest(ALICE, 100n, 11n);
    await emit("CohortRegistry:RoundFailed", fakeEvent({ cohortId: 1n, raised: 100n }, at(REGISTRY)), context());
    await emit("InvestmentCohortManager:Withdrawn", fakeEvent({ cohortId: 1n, investor: ALICE, amount: 100n }, at(MANAGER, 1_700_000_500)), context());
    await emit("InvestmentCohortManager:Withdrawn", fakeEvent({ cohortId: 1n, investor: ALICE, amount: 100n }, at(MANAGER)), context());
    expect(cohort()).toMatchObject({ status: "FAILED", reservedBps: 0 });
    expect(db.__rows(cohortInvestors)[0]).toMatchObject({ withdrawn: 100n });
    expect(db.__rows(investmentRounds)[0].withdrawnTotal).toBe(100n);
    expect(db.__rows(cohortInvestments)[0].endedAt).toEqual(new Date(1_700_000_500 * 1000));
  });
});

describe("cohort manager replacement", () => {
  test("the replaced manager's events about the rounds it created are still projected", async () => {
    await invest(ALICE, 600n, 11n);
    await emit("CohortRegistry:RoundClosed", fakeEvent({ cohortId: 1n, raised: 600n, reservedBps: 2000 }, at(REGISTRY)), context());
    // The community replaces the manager (investor-approved): the old manager's mapping window closes
    db.__getEmitterWindows(MANAGER)[0].activeToBlock = 150n;
    db.__seedWindow({ emitterAddress: MANAGER_2, communityId: 1, moduleKey: "INVESTMENT_COHORT_MANAGER", activeFromBlock: 150n });
    const later = (ts?: number) => ({ ...at(MANAGER, ts), block: 200 });
    await emit("InvestmentCohortManager:TrancheReleased", fakeEvent({ cohortId: 1n, tranche: 0n, amount: 300n, treasury: "0x5afe" }, later()), context());
    await emit("InvestmentCohortManager:MilestoneSubmitted", fakeEvent({ cohortId: 1n, tranche: 1n, evidenceHash: "0xe1", windowEnd: 1n }, later()), context());
    await emit("InvestmentCohortManager:MilestoneResolved", fakeEvent({ cohortId: 1n, tranche: 1n, status: 4 }, later()), context());
    await emit("InvestmentCohortManager:DueDatesShifted", fakeEvent({ cohortId: 1n, totalShift: 1_000n }, later()), context());
    await emit("InvestmentCohortManager:RefundOpened", fakeEvent({ cohortId: 1n }, later()), context());
    expect(db.__rows(investmentRounds)[0]).toMatchObject({ releasedTranches: 1, releasedTotal: 300n, dueDateShift: 1_000n, refundOpen: true });
    expect(milestone(1)).toMatchObject({ status: "MET", evidenceHash: "0xe1" });
    expect(milestone(2).dueDate).toBe(1_700_301_000n);
    expect(db.__rows(unmappedEmitterAlerts)).toHaveLength(0);
  });

  test("a replaced manager cannot open a new round, and events about rounds it never created stay unmapped", async () => {
    db.__getEmitterWindows(MANAGER)[0].activeToBlock = 150n;
    await emit("InvestmentCohortManager:RoundCreated", fakeEvent({ cohortId: 2n, termsHash: "0x7e", tranches: 3n, arbitrator: ARBITRATOR }, { ...at(MANAGER), block: 200 }), context());
    await emit("InvestmentCohortManager:RefundOpened", fakeEvent({ cohortId: 2n }, { ...at(MANAGER), block: 200 }), context());
    expect(db.__rows(investmentRounds)).toHaveLength(1);
    expect(db.__rows(unmappedEmitterAlerts)).toHaveLength(2);
  });
});

describe("milestones and the jury", () => {
  beforeEach(async () => {
    await invest(ALICE, 600n, 11n);
    await invest(BOB, 400n, 12n);
    await emit("CohortRegistry:RoundClosed", fakeEvent({ cohortId: 1n, raised: 1000n, reservedBps: 2000 }, at(REGISTRY)), context());
    await emit("InvestmentCohortManager:MilestoneSubmitted", fakeEvent({ cohortId: 1n, tranche: 1n, evidenceHash: "0xe1", windowEnd: 1_700_090_000n }, at(MANAGER)), context());
  });

  test("a minority objection keeps the milestone SUBMITTED; a cohort majority turns it OBJECTED", async () => {
    await emit("InvestmentCohortManager:MilestoneObjected", fakeEvent({ cohortId: 1n, tranche: 1n, investor: BOB, weight: 400n }, at(MANAGER)), context());
    expect(milestone(1)).toMatchObject({ status: "SUBMITTED", objectedWeight: 400n, objectors: 1, evidenceHash: "0xe1" });
    await emit("InvestmentCohortManager:MilestoneObjected", fakeEvent({ cohortId: 1n, tranche: 1n, investor: ALICE, weight: 600n }, at(MANAGER, 1_700_050_000)), context());
    expect(milestone(1)).toMatchObject({ status: "OBJECTED", objectedWeight: 1000n, objectors: 2, objectedAt: 1_700_050_000n });
  });

  test("the jury path records the dispute, the ruling and the outcome; NOT_MET opens refunds", async () => {
    await emit(
      "InvestmentCohortManager:DisputeRequest",
      fakeEvent({ _arbitrator: ARBITRATOR, _arbitratorDisputeID: 7n, _externalDisputeID: 1n, _templateId: 0n, _templateUri: "" }, at(MANAGER)),
      context()
    );
    await emit("InvestmentCohortManager:MilestoneDisputed", fakeEvent({ cohortId: 1n, tranche: 1n, disputeId: 7n }, at(MANAGER)), context());
    await emit("InvestmentCohortManager:Ruling", fakeEvent({ _arbitrator: ARBITRATOR, _disputeID: 7n, _ruling: 2n }, at(MANAGER)), context());
    await emit("InvestmentCohortManager:MilestoneResolved", fakeEvent({ cohortId: 1n, tranche: 1n, status: 5 }, at(MANAGER)), context());
    await emit("CohortRegistry:ReleasesStopped", fakeEvent({ cohortId: 1n, releasedTotal: 0n }, at(REGISTRY)), context());
    await emit("InvestmentCohortManager:RefundOpened", fakeEvent({ cohortId: 1n }, at(MANAGER)), context());
    expect(milestone(1)).toMatchObject({ status: "NOT_MET", disputeId: 7n, ruling: 2n });
    expect(db.__rows(roundDisputes)[0]).toMatchObject({ cohortId: 1, tranche: 1, ruling: 2n });
    expect(db.__rows(investmentRounds)[0].refundOpen).toBe(true);
    expect(cohort()).toMatchObject({ releasesStopped: true, reservedBps: 0 });
  });

  test("a MET milestone records the tranche it released", async () => {
    await emit("InvestmentCohortManager:MilestoneResolved", fakeEvent({ cohortId: 1n, tranche: 1n, status: 4 }, at(MANAGER)), context());
    await emit("InvestmentCohortManager:TrancheReleased", fakeEvent({ cohortId: 1n, tranche: 1n, amount: 300n, treasury: "0x5afe" }, at(MANAGER)), context());
    expect(milestone(1)).toMatchObject({ status: "MET", releasedAmount: 300n });
  });

  test("review time moves the due dates of milestones still to submit", async () => {
    await emit("InvestmentCohortManager:MilestoneResolved", fakeEvent({ cohortId: 1n, tranche: 1n, status: 4 }, at(MANAGER)), context());
    await emit("InvestmentCohortManager:DueDatesShifted", fakeEvent({ cohortId: 1n, totalShift: 3_000n }, at(MANAGER)), context());
    expect(milestone(1).dueDate).toBe(1_700_200_000n);
    expect(milestone(2).dueDate).toBe(1_700_303_000n);
    expect(db.__rows(investmentRounds)[0].dueDateShift).toBe(3_000n);
    // The event carries the running total: a second shift moves by the difference only
    await emit("InvestmentCohortManager:DueDatesShifted", fakeEvent({ cohortId: 1n, totalShift: 5_000n }, at(MANAGER)), context());
    expect(milestone(2).dueDate).toBe(1_700_305_000n);
  });

  test("the detail route returns the cohort with its round, milestones, objections and investors", async () => {
    await emit("InvestmentCohortManager:MilestoneObjected", fakeEvent({ cohortId: 1n, tranche: 1n, investor: BOB, weight: 400n }, at(MANAGER)), context());
    const res = await get("/communities/:communityId/cohorts/:cohortId", db, { communityId: "1", cohortId: "1" });
    expect(res.status).toBe(200);
    expect(res.body.cohort).toMatchObject({ status: "COLLECTING", raised: "1000", owedTotal: "1500" });
    expect(res.body.round.trancheBps).toEqual([5000, 3000, 2000]);
    expect(res.body.milestones[0].objections).toHaveLength(1);
    expect(res.body.investors).toHaveLength(2);
  });
});

describe("investor approval", () => {
  beforeEach(async () => {
    await emit("CohortRegistry:InvestorApprovalSet", fakeEvent({ investorApproval: APPROVAL }, at(REGISTRY)), context());
    await invest(ALICE, 600n, 11n);
    await invest(BOB, 400n, 12n);
  });

  test("approvals add up per cohort and the route reports a majority of every owed cohort", async () => {
    await emit("InvestorApproval:Approved", fakeEvent({ cohortId: 1n, kind: 1, target: NEW_ROUTER, investor: BOB, weight: 400n }, at(APPROVAL)), context());
    let res = await get("/communities/:communityId/investor-approvals", db, { communityId: "1" }, { kind: "1", target: NEW_ROUTER });
    expect(res.body).toMatchObject({ approved: false, items: [{ cohortId: 1, weight: "400", majority: false }] });
    await emit("InvestorApproval:Approved", fakeEvent({ cohortId: 1n, kind: 1, target: NEW_ROUTER, investor: ALICE, weight: 600n }, at(APPROVAL)), context());
    expect(db.__rows(investorApprovals)[0]).toMatchObject({ weight: 1000n, approvers: 2 });
    res = await get("/communities/:communityId/investor-approvals", db, { communityId: "1" }, { kind: "1", target: NEW_ROUTER });
    expect(res.body.approved).toBe(true);
  });

  test("another community cannot announce this community's InvestorApproval and take its votes", async () => {
    db.__seedWindow({ emitterAddress: REGISTRY_2, communityId: 2, moduleKey: "COHORT_REGISTRY" });
    await emit("CohortRegistry:InvestorApprovalSet", fakeEvent({ investorApproval: APPROVAL }, at(REGISTRY_2)), context());
    await emit("InvestorApproval:Approved", fakeEvent({ cohortId: 1n, kind: 1, target: NEW_ROUTER, investor: BOB, weight: 400n }, at(APPROVAL)), context());
    expect(db.__rows(investorApprovals)).toEqual([expect.objectContaining({ communityId: 1, weight: 400n })]);
  });

  test("a contract that refuses cohortRegistry() is not recorded; a failing node stops the indexer", async () => {
    const announce = () => emit("CohortRegistry:InvestorApprovalSet", fakeEvent({ investorApproval: APPROVAL_2 }, at(REGISTRY)), context());
    client.readContract.mockRejectedValueOnce(refusal("cohortRegistry"));
    await announce();
    expect(db.__rows(investorApprovalContracts).filter((row: any) => row.address === APPROVAL_2)).toHaveLength(0);
    client.readContract.mockRejectedValueOnce(new Error("HTTP request failed"));
    await expect(announce()).rejects.toThrow("HTTP request failed");
  });

  test("an InvestorApproval bound to another community's registry is not recorded", async () => {
    // Community 2 has no contract yet: community 1's admin announces community 2's InvestorApproval first
    db.__seedWindow({ emitterAddress: REGISTRY_2, communityId: 2, moduleKey: "COHORT_REGISTRY" });
    await emit("CohortRegistry:InvestorApprovalSet", fakeEvent({ investorApproval: APPROVAL_2 }, at(REGISTRY)), context());
    await emit("InvestorApproval:Approved", fakeEvent({ cohortId: 1n, kind: 1, target: NEW_ROUTER, investor: BOB, weight: 400n }, at(APPROVAL_2)), context());
    expect(db.__rows(investorApprovals)).toHaveLength(0);
    await emit("CohortRegistry:InvestorApprovalSet", fakeEvent({ investorApproval: APPROVAL_2 }, at(REGISTRY_2)), context());
    await emit("InvestorApproval:Approved", fakeEvent({ cohortId: 1n, kind: 1, target: NEW_ROUTER, investor: BOB, weight: 400n }, at(APPROVAL_2)), context());
    expect(db.__rows(investorApprovals)).toEqual([expect.objectContaining({ communityId: 2 })]);
  });

  test("events from a contract nobody announced are dropped with telemetry", async () => {
    await emit("InvestorApproval:Approved", fakeEvent({ cohortId: 1n, kind: 1, target: NEW_ROUTER, investor: BOB, weight: 400n }, at(BOB)), context());
    expect(db.__rows(investorApprovals)).toHaveLength(0);
    expect(db.__rows(unmappedEmitterAlerts)).toHaveLength(1);
  });

  test("a proposed currency waits for its window and is blocked by a majority of one owed cohort", async () => {
    await emit("InvestorApproval:ObjectionOpened", fakeEvent({ key: "0xkey", endsAt: 1_700_600_000n }, at(APPROVAL)), context());
    await emit("Marketplace:CurrencyProposed", fakeEvent({ currency: EURC, objectionKey: "0xkey" }, at(MARKET)), context());
    await emit("Marketplace:InvestorApprovalSet", fakeEvent({ investorApproval: APPROVAL }, at(MARKET)), context());
    let res = await get("/communities/:communityId/marketplace/currencies", db, { communityId: "1" });
    expect(res.body).toMatchObject({ investmentCurrency: USDC, accepted: [USDC], currencies: [{ currency: EURC, status: "pending", objectionEndsAt: "1700600000", blocked: false }] });
    await emit("InvestorApproval:Objected", fakeEvent({ cohortId: 1n, key: "0xkey", investor: ALICE, weight: 600n }, at(APPROVAL)), context());
    res = await get("/communities/:communityId/marketplace/currencies", db, { communityId: "1" });
    expect(res.body.currencies[0].blocked).toBe(true);
  });

  test("a vetoed currency settles as rejected", async () => {
    await emit("Marketplace:CurrencyProposed", fakeEvent({ currency: EURC, objectionKey: "0xkey" }, at(MARKET)), context());
    await emit("Marketplace:CurrencyRejected", fakeEvent({ currency: EURC }, at(MARKET)), context());
    expect(db.__rows(marketplaceCurrencies)[0]).toMatchObject({ currency: EURC, status: "rejected" });
  });
});

describe("store and marketplace currencies", () => {
  test("an offer carries its project and currency read from the catalog", async () => {
    await emit(
      "StoreCatalog:OfferCreated",
      fakeEvent({ offerId: 3n, communityId: 1n, deliveryRole: "0x00", stockType: 0, provider: ZERO, productId: 0n }, at(CATALOG)),
      context()
    );
    expect(db.__rows(storeOffers)[0]).toMatchObject({ basePrice: 10n, projectId: 5n, currency: EURC });
  });

  test("an order without its own currency is paid in the investment currency", async () => {
    await emit("Marketplace:OrderCreated", fakeEvent({ orderId: 1n, offerId: 3n, buyer: ALICE, amount: 10n, deliverBy: 0n }, at(MARKET)), context());
    client.readContract.mockImplementation(async ({ functionName }: any) => (functionName === "getOrder" ? { currency: EURC } : USDC));
    await emit("Marketplace:OrderCreated", fakeEvent({ orderId: 2n, offerId: 3n, buyer: ALICE, amount: 10n, deliverBy: 0n }, at(MARKET)), context());
    expect(db.__rows(marketplaceOrders).map((o: any) => o.currency)).toEqual([USDC, EURC]);
  });

  test("accepted and removed currencies change status", async () => {
    await emit("Marketplace:CurrencyAccepted", fakeEvent({ currency: EURC }, at(MARKET)), context());
    expect(db.__rows(marketplaceCurrencies)[0].status).toBe("accepted");
    await emit("Marketplace:CurrencyRemoved", fakeEvent({ currency: EURC }, at(MARKET)), context());
    expect(db.__rows(marketplaceCurrencies)[0].status).toBe("removed");
  });
});
