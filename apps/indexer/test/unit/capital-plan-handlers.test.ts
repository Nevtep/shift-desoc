import { beforeEach, describe, expect, test } from "vitest";
import { capitalPlans } from "../../ponder.schema";
import { emit } from "../support/ponder-stub";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";

import "../../src/economy/capital-plan-handlers";

const MANAGER = "0xc0a0000000000000000000000000000000000006";
let db: any;
const context = () => ({ db, network: { chainId: 84532 }, client: {} });
const ev = (args: Record<string, unknown>, logIndex: number) => fakeEvent(args, { emitter: MANAGER, logIndex });
const plan = () => db.__rows(capitalPlans)[0];

beforeEach(async () => {
  db = createFakeDb();
  db.__seedWindow({ emitterAddress: MANAGER, communityId: 1, moduleKey: "INVESTMENT_COHORT_MANAGER" });
  await emit("InvestmentCohortManager:PlanCreated", ev({ planId: 1n, termsHash: "0x01", tranches: 2n, cohortIds: [1n] }, 0), context());
});

describe("plan totals follow commitments", () => {
  test("Committed raises totalCommit and counts a new investor once", async () => {
    await emit("InvestmentCohortManager:Committed", ev({ planId: 1n, investor: "0xA1", amount: 100n }, 1), context());
    await emit("InvestmentCohortManager:Committed", ev({ planId: 1n, investor: "0xA1", amount: 50n }, 2), context());
    await emit("InvestmentCohortManager:Committed", ev({ planId: 1n, investor: "0xB2", amount: 25n }, 3), context());
    expect(plan()).toMatchObject({ totalCommit: 175n, investors: 2, status: "committing" });
  });

  test("a refund enabled without CommitmentsClosed still shows the committed total", async () => {
    await emit("InvestmentCohortManager:Committed", ev({ planId: 1n, investor: "0xA1", amount: 100n }, 1), context());
    await emit("InvestmentCohortManager:RefundEnabled", ev({ planId: 1n }, 2), context());
    expect(plan()).toMatchObject({ totalCommit: 100n, investors: 1, status: "refunding" });
  });

  test("CommitmentsClosed stays authoritative", async () => {
    await emit("InvestmentCohortManager:Committed", ev({ planId: 1n, investor: "0xA1", amount: 100n }, 1), context());
    await emit("InvestmentCohortManager:CommitmentsClosed", ev({ planId: 1n, totalCommit: 100n, investors: 1n }, 2), context());
    expect(plan()).toMatchObject({ totalCommit: 100n, investors: 1, status: "active" });
  });
});
