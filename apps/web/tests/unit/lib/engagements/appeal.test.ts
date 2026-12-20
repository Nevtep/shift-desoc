import { describe, expect, it } from "vitest";

import { appealUntil, canSubmitAppeal } from "../../../../lib/engagements/appeal";

const P = "0x00000000000000000000000000000000000000aa";

describe("canSubmitAppeal", () => {
  it("is true only for the participant of a REJECTED engagement", () => {
    expect(canSubmitAppeal({ indexedStatus: "REJECTED", participant: P, account: P.toUpperCase().replace("0X", "0x") })).toBe(true);
    expect(canSubmitAppeal({ indexedStatus: "APPROVED", participant: P, account: P })).toBe(false);
    expect(canSubmitAppeal({ indexedStatus: "REJECTED", participant: P, account: "0x00000000000000000000000000000000000000bb" })).toBe(false);
    expect(canSubmitAppeal({ indexedStatus: "REJECTED", participant: P, account: undefined })).toBe(false);
  });
});

describe("appealUntil", () => {
  it("is seven days after the rejection, and unknown without its date", () => {
    expect(appealUntil("2026-01-01T00:00:00.000Z")).toEqual(new Date("2026-01-08T00:00:00.000Z"));
    expect(appealUntil(null)).toBeNull();
  });
});
