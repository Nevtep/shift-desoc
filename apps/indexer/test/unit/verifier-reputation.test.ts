import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { appealJurors, engagementAppeals, verifierEvents, verifierReputation, verifiers } from "../../ponder.schema";
import { addr, createFlow } from "../support/appeal-flow";
import { get } from "../support/route-client";

const DETAIL = "/communities/:communityId/verifiers/:address";
const ROSTER = "/communities/:communityId/verifiers";
const WALLET = "/verifiers/:address/reputation";
const [A, B, C, D] = [addr(0xa), addr(0xb), addr(0xc), addr(0xd)];

beforeAll(async () => {
  await import("../../src/index.js");
});

const reputationOf = (db: any, verifier: string) => {
  const row = db.__rows(verifierReputation).find((r: any) => r.verifier === verifier);
  return row && { votes: row.votes, matches: row.matches, missed: row.missed, accuracyBps: row.accuracyBps };
};
const rep = (votes: number, matches: number, missed: number, accuracyBps: number | null) => ({ votes, matches, missed, accuracyBps });

/** Engagement 7 rejected by quorum: A rejects, B approves, C never votes (early resolution). */
const rejected = async () => {
  const flow = createFlow();
  await flow.submit(7n);
  await flow.draw(7n, [A, B, C]);
  await flow.vote(7n, A, false);
  await flow.vote(7n, B, true);
  await flow.resolved(7n, 2);
  return flow;
};

describe("verifier accuracy against the final outcome (SHI-302)", () => {
  it("counts nothing while the engagement is pending", async () => {
    const flow = createFlow();
    await flow.submit(7n);
    await flow.draw(7n, [A]);
    await flow.vote(7n, A, true);

    expect(flow.db.__rows(verifierReputation)).toEqual([]);
  });

  it("counts matches once per resolved engagement, and a silent juror of an early quorum not at all", async () => {
    const flow = await rejected();
    await flow.resolved(7n, 2); // replay

    expect(reputationOf(flow.db, A)).toEqual(rep(1, 1, 0, 10_000));
    expect(reputationOf(flow.db, B)).toEqual(rep(1, 0, 0, 0));
    expect(reputationOf(flow.db, C)).toBeUndefined();
  });

  it("counts an expired panel's silent jurors as missed, outside accuracy", async () => {
    const flow = createFlow();
    await flow.submit(7n);
    await flow.draw(7n, [A, C]);
    await flow.vote(7n, A, false);
    await flow.expire(7n, [C]);

    expect(reputationOf(flow.db, C)).toEqual(rep(0, 0, 1, null));
    expect(reputationOf(flow.db, A)).toEqual(rep(1, 1, 0, 10_000));
  });

  it("moves first-panel matches when an appeal flips the outcome, and counts the appeal panel", async () => {
    const flow = await rejected();
    await flow.appeal(5n, 7n);
    await flow.drawAppeal(5n, 7n, [D, C]);
    await flow.voteAppeal(5n, 7n, D, true);
    expect(reputationOf(flow.db, D)).toBeUndefined();
    await flow.voteAppeal(5n, 7n, C, true, 1);

    expect(reputationOf(flow.db, A)).toEqual(rep(1, 0, 0, 0));
    expect(reputationOf(flow.db, B)).toEqual(rep(1, 1, 0, 10_000));
    expect(reputationOf(flow.db, D)).toEqual(rep(1, 1, 0, 10_000));
    expect(reputationOf(flow.db, C)).toEqual(rep(1, 1, 0, 10_000));
  });

  it("marks silent jurors of an expired appeal as NO_VOTE and missed", async () => {
    const flow = await rejected();
    await flow.appeal(5n, 7n);
    await flow.drawAppeal(5n, 7n, [C, D]);
    await flow.voteAppeal(5n, 7n, D, true);
    await flow.expireAppeal(5n);

    expect(flow.db.__rows(appealJurors).map((r: any) => r.decision)).toEqual(["NO_VOTE", "APPROVE"]);
    expect(reputationOf(flow.db, C)).toEqual(rep(0, 0, 1, null));
    expect(reputationOf(flow.db, D)).toEqual(rep(1, 0, 0, 0));
    expect(reputationOf(flow.db, A)).toEqual(rep(1, 1, 0, 10_000));
  });

  it("closes an appeal whose panel was never drawn without inventing jurors (SHI-346)", async () => {
    const flow = await rejected();
    await flow.appeal(5n, 7n);
    await flow.expireAppeal(5n);

    expect(flow.db.__rows(engagementAppeals)).toMatchObject([{ appealId: 5, status: "REJECTED" }]);
    expect(flow.db.__rows(appealJurors)).toEqual([]);
    expect(reputationOf(flow.db, A)).toEqual(rep(1, 1, 0, 10_000));
    expect(reputationOf(flow.db, B)).toEqual(rep(1, 0, 0, 0));
    expect(reputationOf(flow.db, C)).toBeUndefined();
  });

  it("rounds accuracy to basis points", async () => {
    const flow = createFlow();
    for (const [id, approve] of [[1n, true], [2n, true], [3n, false]] as const) {
      await flow.submit(id);
      await flow.draw(id, [A]);
      await flow.vote(id, A, approve);
      await flow.resolved(id, 1);
    }
    expect(reputationOf(flow.db, A)).toEqual(rep(3, 2, 0, 6667));
  });

  it("does not read WORK points, SBTs or positions", () => {
    const source = readFileSync(join(__dirname, "../../src/verifiers/reputation.ts"), "utf8");
    expect(source).not.toMatch(/engagementSbts|positionTypes|reputationPoints/);
  });
});

const rosterRow = (verifier: string) => ({
  id: `3:${verifier}`, communityId: 3, verifier, power: 1n, isBanned: false, banReasonCid: null,
  lastEventName: "VerifierGranted", lastEventTxHash: "0x1", lastEventBlock: 1n, updatedAt: new Date(),
});

describe("reputation in verifier responses (SHI-302 S7)", () => {
  it("adds reputation to the detail (with history) and to every roster item", async () => {
    const { db } = await rejected();
    for (const verifier of [A, D]) await db.insert(verifiers).values(rosterRow(verifier));
    await db.insert(verifierEvents).values({
      id: "e1", communityId: 3, verifier: A, kind: "GRANTED", amount: 1n, txHash: "0x1", logIndex: 0, blockNumber: 1n, occurredAt: new Date(),
    });

    const detail = await get(DETAIL, db, { communityId: "3", address: A });
    expect(detail.body.reputation).toEqual(rep(1, 1, 0, 10_000));
    expect(detail.body.history).toMatchObject([{ amount: "1", blockNumber: "1" }]);

    const roster = await get(ROSTER, db, { communityId: "3" });
    expect(Object.fromEntries(roster.body.items.map((i: any) => [i.verifier, i.reputation]))).toEqual({
      [A]: rep(1, 1, 0, 10_000),
      [D]: rep(0, 0, 0, null),
    });
  });

  it("lists a wallet's reputation per community and rejects a malformed address", async () => {
    const { db } = await rejected();

    expect((await get(WALLET, db, { address: A.toUpperCase().replace("0X", "0x") })).body).toEqual({
      address: A,
      communities: [{ communityId: 3, ...rep(1, 1, 0, 10_000) }],
    });
    expect((await get(WALLET, db, { address: D })).body).toEqual({ address: D, communities: [] });
    expect((await get(WALLET, db, { address: "0x1" })).status).toBe(400);
  });
});
