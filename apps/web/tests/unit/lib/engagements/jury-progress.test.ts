import { describe, expect, it } from "vitest";

import type { ChainEngagement } from "../../../../lib/engagements/chain-state";
import { JURY_LATE_MS, engagementJury, juryWait, parseJuryRequest, requestFrom, timeLeft, type JuryRequest } from "../../../../lib/engagements/jury-progress";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const row = {
  communityId: 3, engagementsAddress: "0x00000000000000000000000000000000000000e1", engagementId: 7, appealId: null, randomness: "0x00000000000000000000000000000000000000c1",
  requestId: "57896044618658097711785492504343953926634992332820282019728792003956564819967", price: "11000000000000", requestedAt: "2023-11-14T22:15:02.000Z", requestedAtBlock: "102",
  requestTxHash: "0x66", status: "WAITING_NUMBER", numberReceivedAt: null, assignedAt: null, assignedTxHash: null, resolvedAt: null,
};
const request = (status: JuryRequest["status"] = "WAITING_NUMBER"): JuryRequest => ({ ...parseJuryRequest(row)!, status });
const chain = (over: Partial<ChainEngagement> = {}): ChainEngagement => ({
  valuableActionId: 1, participant: "0xa", evidenceCid: "c", status: "PENDING", createdAt: new Date(NOW - 60_000), verifyDeadline: new Date(NOW + HOUR), jurors: [], approvals: 0, rejections: 0, resolved: false, ...over,
});

describe("parseJuryRequest", () => {
  it("keeps the id whole: it does not fit a number", () => {
    expect(parseJuryRequest(row)).toEqual({ engagements: row.engagementsAddress, randomness: row.randomness, requestId: BigInt(row.requestId), status: "WAITING_NUMBER" });
  });
  it.each([[null], [undefined], ["x"], [{ ...row, requestId: "abc" }], [{ ...row, requestId: undefined }], [{ ...row, randomness: "0x1" }], [{ ...row, status: "OTHER" }]])("is null for %j", (raw) => {
    expect(parseJuryRequest(raw)).toBeNull();
  });
  it("only counts for the contract it was made in: ids restart in a new one", () => {
    expect(requestFrom(request(), row.engagementsAddress.toUpperCase().replace("0X", "0x"))).toEqual(request());
    expect(requestFrom(request(), "0x00000000000000000000000000000000000000e2")).toBeNull();
    expect(requestFrom(null, row.engagementsAddress)).toBeNull();
  });
});

describe("juryWait", () => {
  it("waits, is late after the limit, and only NUMBER_RECEIVED can be finished by hand", () => {
    const at = new Date(NOW);
    expect(juryWait(at, request(), NOW + JURY_LATE_MS)).toBe("waiting");
    expect(juryWait(at, request(), NOW + JURY_LATE_MS + 1)).toBe("late");
    expect(juryWait(at, null, NOW)).toBe("waiting");
    expect(juryWait(at, request("NUMBER_RECEIVED"), NOW)).toBe("numberReceived");
    // The indexer saw the assignment first: the chain read follows in seconds
    expect(juryWait(at, request("ASSIGNED"), NOW + JURY_LATE_MS + 1)).toBe("waiting");
    expect(juryWait(at, request("CLOSED_WITHOUT_JURY"), NOW)).toBe("waiting");
  });
});

describe("engagementJury: one state for each moment", () => {
  const at = (over: Partial<ChainEngagement> = {}, status?: JuryRequest["status"]) => engagementJury(chain(over), status ? request(status) : null, NOW);
  const jurors = ["0xb", "0xc"];
  it.each([
    ["waiting", at(), { phase: "waiting", wait: "waiting", ended: false }],
    ["late", at({ createdAt: new Date(NOW - JURY_LATE_MS - 1) }), { phase: "waiting", wait: "late", ended: false }],
    ["number received", at({}, "NUMBER_RECEIVED"), { phase: "waiting", wait: "numberReceived", ended: false }],
    ["last second of the window", at({ verifyDeadline: new Date(NOW) }), { phase: "waiting", wait: "waiting", ended: false }],
    ["window over", at({ verifyDeadline: new Date(NOW - 1) }), { phase: "waiting", wait: "waiting", ended: true }],
    ["window over, the number can still be used", at({ verifyDeadline: new Date(NOW - 1) }, "NUMBER_RECEIVED"), { phase: "waiting", wait: "numberReceived", ended: true }],
    ["voting", at({ jurors }, "NUMBER_RECEIVED"), { phase: "voting", ended: false }],
    ["vote over", at({ jurors, verifyDeadline: new Date(NOW - 1) }), { phase: "voting", ended: true }],
    ["closed without a jury", at({ status: "REJECTED", resolved: true }), { phase: "closedWithoutJury" }],
    ["rejected by its jury", at({ status: "REJECTED", resolved: true, jurors }), { phase: "done" }],
    ["approved", at({ status: "APPROVED", resolved: true, jurors }), { phase: "done" }],
  ])("%s", (_name, actual, expected) => {
    expect(actual).toEqual(expected);
  });
  it("is unknown without a chain read", () => {
    expect(engagementJury(null, request(), NOW)).toBeNull();
  });
});

describe("timeLeft", () => {
  it.each([
    [3 * 24 * HOUR + 4 * HOUR + 59_000, "3 d 4 h"],
    [24 * HOUR, "1 d"],
    [5 * HOUR + 20 * 60_000, "5 h 20 min"],
    [59 * 60_000 + 59_000, "59 min"],
    [59_000, "< 1 min"],
  ])("%i ms is %s", (ms, text) => {
    expect(timeLeft(ms)).toBe(text);
  });
});
