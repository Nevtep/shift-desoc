import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  appealJurors,
  engagementAppeals,
  engagements,
  fraudReports,
  jurorAssignments,
  jurorSelections,
} from "../../ponder.schema";
import { moduleKeys } from "../../src/discovery/module-keys";
import { decodeSelectionId } from "../../src/verifiers/selection-id";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";
import { emit } from "../support/ponder-stub";

const EMITTER = "0x00000000000000000000000000000000000000aa";
const APPEAL_5 = (1n << 128n) + 5n;
const JUROR = "0x00000000000000000000000000000000000000B1";

beforeAll(async () => {
  await import("../../src/index.js");
});

describe("decodeSelectionId", () => {
  it("keeps engagement ids, removes the appeal offset without losing precision and refuses what no column holds", () => {
    expect(decodeSelectionId(7n)).toEqual({ kind: "engagement", engagementId: 7 });
    expect(decodeSelectionId(1n << 128n)).toEqual({ kind: "appeal", appealId: 0 });
    expect(decodeSelectionId(APPEAL_5)).toEqual({ kind: "appeal", appealId: 5 });
    expect(decodeSelectionId(1n << 40n)).toBeNull();
    expect(decodeSelectionId((1n << 128n) + (1n << 40n))).toBeNull();
  });
});

describe("VerifierManager selections (SHI-299)", () => {
  let db: any;
  const context = () => ({ db, network: { chainId: 84532 } });
  const selected = (id: bigint) =>
    emit(
      "VerifierManager:JurorsSelected",
      fakeEvent({ engagementId: id, communityId: 3n, jurors: [JUROR], powers: [10n], seed: 99n, weighted: false }),
      context()
    );

  beforeEach(() => {
    db = createFakeDb();
    db.__seedWindow({ emitterAddress: EMITTER, communityId: 3, moduleKey: moduleKeys.VERIFIER_MANAGER });
  });

  it("projects an appeal draw as appeal jurors and writes nothing keyed by engagement", async () => {
    await selected(APPEAL_5);
    await selected(APPEAL_5);

    expect(db.__rows(appealJurors)).toEqual([
      { id: `3:5:${JUROR.toLowerCase()}`, communityId: 3, appealId: 5, juror: JUROR.toLowerCase(), decision: null, decidedAt: null },
    ]);
    expect(db.__rows(engagements)).toEqual([]);
    expect(db.__rows(jurorAssignments)).toEqual([]);
    expect(db.__rows(jurorSelections)).toEqual([]);
  });

  it("projects an engagement draw as before, even when the engagement row was never indexed", async () => {
    await selected(7n);

    expect(db.__rows(jurorAssignments)).toMatchObject([{ id: `3:7:${JUROR.toLowerCase()}`, engagementId: 7, weight: 10n }]);
    expect(db.__rows(jurorSelections)).toMatchObject([{ id: "3:7", engagementId: 7, jurorCount: 1, totalPower: 10n }]);
    expect(db.__rows(appealJurors)).toEqual([]);
  });

  it("drops a selection id no column can hold, with a warning, instead of halting", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await selected(1n << 100n);

    expect(db.__rows(jurorSelections)).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  const reported = (id: bigint) =>
    emit("VerifierManager:FraudReported", fakeEvent({ engagementId: id, communityId: 3n, offenders: [JUROR], evidenceCID: "cid" }), context());

  it("files a fraud report on an appeal panel under the appealed engagement", async () => {
    await db.insert(engagementAppeals).values({
      id: "3:5", appealId: 5, communityId: 3, engagementId: 7, appellant: "0xabc", reason: "r", status: "REJECTED",
      submittedAt: new Date(), txHash: "0x1", blockNumber: 1n, panelDrawnAt: null, panelTxHash: null, approvalsCount: 0, rejectionsCount: 0, lastVoteTxHash: null,
    });

    await reported(APPEAL_5);

    expect(db.__rows(fraudReports)).toMatchObject([{ communityId: 3, engagementId: 7, offenders: JSON.stringify([JUROR.toLowerCase()]) }]);
  });

  it("skips a fraud report for an appeal it never saw, and keeps engagement reports unchanged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await reported(APPEAL_5);
    expect(db.__rows(fraudReports)).toEqual([]);

    await reported(7n);
    expect(db.__rows(fraudReports)).toMatchObject([{ engagementId: 7 }]);
    warn.mockRestore();
  });
});
