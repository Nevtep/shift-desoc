import { beforeAll, describe, expect, it } from "vitest";

import { appealJurors, engagementAppeals, engagements } from "../../ponder.schema";
import { addr, createFlow } from "../support/appeal-flow";
import { get } from "../support/route-client";

const APPEAL_PATH = "/communities/:communityId/appeals/:appealId";
const [A, B, C] = [addr(0xa), addr(0xb), addr(0xc)];

beforeAll(async () => {
  await import("../../src/index.js");
});

const appealed = async () => {
  const flow = createFlow();
  await flow.submit(7n);
  await flow.draw(7n, [addr(1)]);
  await flow.resolved(7n, 2);
  await flow.appeal(5n, 7n);
  return flow;
};

const read = (db: any, appealId = "5") => get(APPEAL_PATH, db, { communityId: "3", appealId });

describe("appeal panel projection and GET /communities/:communityId/appeals/:appealId (SHI-309)", () => {
  it("answers an undrawn appeal with an empty panel and no tally", async () => {
    const { db } = await appealed();

    const { status, body } = await read(db);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      communityId: 3, appealId: 5, engagementId: 7, status: "PENDING", panelDrawnAt: null,
      approvalsCount: null, rejectionsCount: null, jurors: [],
    });
  });

  it("records the panel and each vote once, and an approved appeal flips the engagement", async () => {
    const flow = await appealed();
    await flow.drawAppeal(5n, 7n, [A, B, C]);
    await flow.voteAppeal(5n, 7n, A.toUpperCase().replace("0X", "0x"), true);
    await flow.voteAppeal(5n, 7n, B, false);
    await flow.voteAppeal(5n, 7n, B, false); // replay
    await flow.voteAppeal(5n, 7n, C, true, 1);

    const { body } = await read(flow.db);
    expect(body).toMatchObject({ status: "APPROVED", approvalsCount: 2, rejectionsCount: 1 });
    expect(typeof body.panelDrawnAt).toBe("string");
    expect(body.jurors).toEqual([
      { juror: A, decision: "APPROVE", decidedAt: expect.any(String) },
      { juror: B, decision: "REJECT", decidedAt: expect.any(String) },
      { juror: C, decision: "APPROVE", decidedAt: expect.any(String) },
    ]);
    expect(flow.db.__rows(engagements)).toMatchObject([{ id: "3:7", status: "APPROVED" }]);
    expect(flow.db.__rows(engagementAppeals)).toMatchObject([{ id: "3:5", status: "APPROVED" }]);
  });

  it("keeps the panel of an appeal whose submission was never indexed, without halting", async () => {
    const flow = createFlow();
    await flow.drawAppeal(9n, 7n, [A]);
    await flow.voteAppeal(9n, 7n, A, true);

    expect(flow.db.__rows(appealJurors)).toMatchObject([{ appealId: 9, juror: A, decision: "APPROVE" }]);
    expect(flow.db.__rows(engagementAppeals)).toEqual([]);
  });

  it("adds appealJurors to the engagement detail and keeps its other keys", async () => {
    const flow = await appealed();
    await flow.drawAppeal(5n, 7n, [A]);

    const { body } = await get("/engagements/:id", flow.db, { id: "3:7" });
    expect(Object.keys(body)).toEqual(["engagement", "jurors", "appeals", "sbts", "appealJurors", "juryRequest"]);
    expect(body.appealJurors).toMatchObject([{ appealId: 5, juror: A, decision: null }]);
  });

  it("rejects malformed ids and answers 404 for an unknown appeal", async () => {
    const { db } = createFlow();
    expect((await read(db, "x")).status).toBe(400);
    expect((await read(db, "0")).status).toBe(400);
    expect((await read(db, "99999999999")).status).toBe(400);
    expect((await read(db, "5")).status).toBe(404);
  });
});
