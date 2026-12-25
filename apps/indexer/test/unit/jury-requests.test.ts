import { beforeAll, describe, expect, it } from "vitest";

import { appealJurors, engagementAppeals, engagements, jurorAssignments, jurorSelections, juryRequests } from "../../ponder.schema";
import { addr, APPEAL_BASE, createFlow, ENGAGEMENTS, RANDOMNESS } from "../support/appeal-flow";
import { get } from "../support/route-client";

const OTHER_RANDOMNESS = "0x00000000000000000000000000000000000000c2";
const [A, B, C] = [addr(0xa), addr(0xb), addr(0xc)];
// As large as the ids of the Wrapper: they do not fit in a JavaScript number
const REQUEST = 2n ** 255n + 1n;
const APPEAL_REQUEST = REQUEST + 2n;

type Flow = ReturnType<typeof createFlow>;

beforeAll(async () => {
  await import("../../src/index.js");
  await import("../../src/engagements/jury-request-handlers.js");
});

const detail = async (flow: Flow, id = "3:7") => (await get("/engagements/:id", flow.db, { id })).body;
const appealOf = async (flow: Flow, appealId = "5", communityId = "3") =>
  (await get("/communities/:communityId/appeals/:appealId", flow.db, { communityId, appealId })).body;
const list = (flow: Flow, query: Record<string, string> = {}, communityId = "3") =>
  get("/communities/:communityId/jury-requests", flow.db, { communityId }, query);

const submitted = async (flow = createFlow(), requestId = REQUEST, randomness = RANDOMNESS) => {
  await flow.submit(7n);
  await flow.request(requestId, 7n, 0n, randomness);
  return flow;
};

const appealed = async () => {
  const flow = await submitted();
  await flow.numberArrives(REQUEST, 7n);
  await flow.draw(7n, [A]);
  await flow.vote(7n, A, false);
  await flow.resolved(7n, 2);
  await flow.appeal(5n, 7n);
  await flow.request(APPEAL_REQUEST, 7n, 5n);
  return flow;
};

describe("the request of a jury and its state (SHI-348)", () => {
  it("serves the request while its number is awaited, and the jury when it is drawn", async () => {
    const flow = await submitted();

    expect((await detail(flow)).juryRequest).toEqual({
      communityId: 3,
      engagementId: 7,
      appealId: null,
      engagementsAddress: ENGAGEMENTS,
      status: "WAITING_NUMBER",
      randomness: RANDOMNESS,
      requestId: REQUEST.toString(),
      price: "11000000000000",
      requestedAt: expect.any(String),
      requestedAtBlock: "102",
      requestTxHash: expect.any(String),
      numberReceivedAt: null,
      assignedAt: null,
      assignedTxHash: null,
      resolvedAt: null,
    });

    await flow.numberArrives(REQUEST, 7n);
    await flow.draw(7n, [A, B]);

    const body = await detail(flow);
    expect(body.juryRequest).toMatchObject({ status: "ASSIGNED", numberReceivedAt: expect.any(String), assignedAt: expect.any(String), assignedTxHash: expect.any(String) });
    expect(body.jurors).toHaveLength(2);
  });

  it("offers the recovery when the assignment failed, until someone finishes it", async () => {
    const flow = await submitted();
    await flow.numberArrives(REQUEST, 7n); // and AssignmentFailed: no jury came in this transaction

    expect((await list(flow, { status: "NUMBER_RECEIVED" })).body.items).toMatchObject([
      { engagementId: 7, appealId: null, status: "NUMBER_RECEIVED", randomness: RANDOMNESS, requestId: REQUEST.toString() },
    ]);

    await flow.draw(7n, [A]); // finishAssignment emits nothing of its own
    expect((await detail(flow)).juryRequest.status).toBe("ASSIGNED");
    expect((await list(flow, { status: "NUMBER_RECEIVED" })).body.items).toEqual([]);
  });

  it("closes without a jury, and a late number does not ask for a recovery", async () => {
    const flow = await submitted();
    await flow.resolved(7n, 2);
    expect((await detail(flow)).juryRequest).toMatchObject({ status: "CLOSED_WITHOUT_JURY", resolvedAt: expect.any(String), numberReceivedAt: null });

    await flow.numberArrives(REQUEST, 7n);
    expect((await detail(flow)).juryRequest).toMatchObject({ status: "CLOSED_WITHOUT_JURY", numberReceivedAt: expect.any(String) });
  });

  it("closes without a jury when nobody finished a failed assignment in time", async () => {
    const flow = await submitted();
    await flow.numberArrives(REQUEST, 7n);
    await flow.resolved(7n, 2);
    expect((await detail(flow)).juryRequest.status).toBe("CLOSED_WITHOUT_JURY");
  });

  it("keeps ASSIGNED after the jury resolves the work", async () => {
    const flow = await submitted();
    await flow.numberArrives(REQUEST, 7n);
    await flow.draw(7n, [A]);
    await flow.resolved(7n, 1);
    expect((await detail(flow)).juryRequest.status).toBe("ASSIGNED");
  });

  it("follows the jury of an appeal apart from the first one", async () => {
    const flow = await appealed();
    expect((await appealOf(flow)).juryRequest).toMatchObject({ appealId: 5, engagementId: 7, status: "WAITING_NUMBER", requestId: APPEAL_REQUEST.toString() });

    await flow.numberArrives(APPEAL_REQUEST, APPEAL_BASE + 5n);
    expect((await appealOf(flow)).juryRequest.status).toBe("NUMBER_RECEIVED");

    await flow.drawAppeal(5n, 7n, [B, C]);
    const body = await detail(flow);
    expect(body.juryRequest).toMatchObject({ appealId: null, status: "ASSIGNED" });
    expect(body.appeals).toMatchObject([{ appealId: 5, juryRequest: { status: "ASSIGNED", appealId: 5 } }]);
    expect(body.jurors).toHaveLength(1);
    expect(body.appealJurors).toHaveLength(2);
  });

  it("closes an appeal nobody drew", async () => {
    const flow = await appealed();
    await flow.expireAppeal(5n);
    await flow.numberArrives(APPEAL_REQUEST, APPEAL_BASE + 5n);
    expect((await appealOf(flow)).juryRequest.status).toBe("CLOSED_WITHOUT_JURY");
  });

  it("accepts the answer of a replaced provider, and tells equal request ids apart by provider", async () => {
    const flow = await submitted();
    await flow.submit(8n);
    await flow.request(REQUEST, 8n, 0n, OTHER_RANDOMNESS); // after JuryRandomnessSet

    await flow.numberArrives(REQUEST, 7n, RANDOMNESS);
    expect((await detail(flow, "3:7")).juryRequest).toMatchObject({ status: "NUMBER_RECEIVED", randomness: RANDOMNESS });
    expect((await detail(flow, "3:8")).juryRequest).toMatchObject({ status: "WAITING_NUMBER", randomness: OTHER_RANDOMNESS });

    await flow.numberArrives(REQUEST, 8n, OTHER_RANDOMNESS);
    expect((await detail(flow, "3:8")).juryRequest.status).toBe("NUMBER_RECEIVED");
  });

  it("ignores numbers nobody requested, and numbers for another jury", async () => {
    const flow = await submitted();
    await flow.numberArrives(REQUEST, 7n, addr(0xbad));
    await flow.numberArrives(REQUEST + 1n, 7n);
    await flow.numberArrives(REQUEST, 8n);
    await flow.numberArrives(REQUEST, APPEAL_BASE + 7n);
    expect((await detail(flow)).juryRequest.status).toBe("WAITING_NUMBER");
  });

  it("keeps two communities apart, also when one claims the request of the other", async () => {
    const three = createFlow();
    const four = createFlow({ db: three.db, communityId: 4, engagements: addr(0xe4), manager: addr(0xa4) });
    await submitted(four); // the same provider, request and engagement id, first
    await submitted(three);

    await three.numberArrives(REQUEST, 7n);
    await three.draw(7n, [A]);

    expect((await detail(three, "3:7")).juryRequest.status).toBe("ASSIGNED");
    expect((await detail(three, "4:7")).juryRequest.status).not.toBe("ASSIGNED");
    expect((await list(three)).body.items).toMatchObject([{ communityId: 3 }]);
    expect((await list(three, {}, "4")).body.items).toMatchObject([{ communityId: 4 }]);
  });

  it("follows a request made before Engagements was replaced, next to the same id in the new one", async () => {
    const flow = await submitted();
    flow.db.__getEmitterWindows(ENGAGEMENTS)[0].activeToBlock = 102n;
    const after = createFlow({ db: flow.db, engagements: addr(0xe9) });
    for (let i = 0; i < 5; i += 1) after.tx();
    await submitted(after, REQUEST + 7n);

    await flow.numberArrives(REQUEST, 7n);
    await flow.draw(7n, [A]);

    expect((await list(flow, { status: "ASSIGNED" })).body.items).toMatchObject([{ engagementsAddress: ENGAGEMENTS }]);
    expect((await detail(flow)).juryRequest).toMatchObject({ status: "WAITING_NUMBER", engagementsAddress: addr(0xe9) });
  });

  it("ends the same after the same events arrive again", async () => {
    const flow = await appealed();
    await flow.numberArrives(APPEAL_REQUEST, APPEAL_BASE + 5n);
    await flow.drawAppeal(5n, 7n, [B, C]);
    await flow.voteAppeal(5n, 7n, B, true, 1);
    const state = () => structuredClone([juryRequests, engagements, engagementAppeals, jurorAssignments, jurorSelections, appealJurors].map((table) => flow.db.__rows(table)));

    const before = state();
    await flow.replay();
    expect(state()).toEqual(before);
  });

  it("does not erase a vote when the draw arrives again", async () => {
    const flow = await submitted();
    await flow.numberArrives(REQUEST, 7n);
    await flow.draw(7n, [A]);
    await flow.vote(7n, A, true);
    await flow.replay("VerifierManager:JurorsSelected");
    expect(flow.db.__rows(jurorAssignments)).toMatchObject([{ decision: "APPROVE", weight: 1n }]);
  });
});

describe("where the request is served (SHI-348)", () => {
  it("comes with each engagement of the list and with the jury", async () => {
    const flow = await submitted();
    await flow.submit(8n); // without a request: made before this change

    const { body } = await get("/engagements", flow.db, {}, { communityId: "3" });
    expect(body.items).toMatchObject([
      { engagementId: 8, juryRequest: null },
      { engagementId: 7, juryRequest: { status: "WAITING_NUMBER" } },
    ]);
    const jury = await get("/communities/:communityId/engagements/:engagementId/jury", flow.db, { communityId: "3", engagementId: "7" });
    expect(jury.body).toMatchObject({ selection: null, jurors: [], juryRequest: { status: "WAITING_NUMBER" } });
  });

  it("lists the requests of a community newest first, by state and page, and refuses bad input", async () => {
    const flow = await submitted();
    await flow.submit(8n);
    await flow.request(REQUEST + 1n, 8n);

    const { body } = await list(flow);
    expect(body).toMatchObject({ communityId: 3, items: [{ engagementId: 8 }, { engagementId: 7 }], nextOffset: 2 });
    expect((await list(flow, { limit: "1", offset: "1" })).body.items).toMatchObject([{ engagementId: 7 }]);
    expect((await list(flow, { status: "number_received" })).body.items).toEqual([]);
    expect((await list(flow, { status: "LOST" })).status).toBe(400);
    expect((await list(flow, {}, "x")).status).toBe(400);
  });
});
