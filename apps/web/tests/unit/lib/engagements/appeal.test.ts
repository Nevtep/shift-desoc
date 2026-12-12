import { describe, expect, it } from "vitest";

import { canSubmitAppeal, formatAppealError } from "../../../../lib/engagements/appeal";

const P = "0x00000000000000000000000000000000000000aa";

describe("canSubmitAppeal", () => {
  it("is true only for the participant of a REJECTED engagement", () => {
    expect(canSubmitAppeal({ indexedStatus: "REJECTED", participant: P, account: P.toUpperCase().replace("0X", "0x") })).toBe(true);
    expect(canSubmitAppeal({ indexedStatus: "APPROVED", participant: P, account: P })).toBe(false);
    expect(canSubmitAppeal({ indexedStatus: "REJECTED", participant: P, account: "0x00000000000000000000000000000000000000bb" })).toBe(false);
    expect(canSubmitAppeal({ indexedStatus: "REJECTED", participant: P, account: undefined })).toBe(false);
  });
});

describe("formatAppealError", () => {
  it("explains known reverts and wallet cancellation", () => {
    expect(formatAppealError(new Error("execution reverted: Appeal window closed"))).toMatch(/cannot be appealed/);
    expect(formatAppealError(new Error("User rejected the request"))).toMatch(/cancelled in the wallet/);
    expect(formatAppealError(new Error("execution reverted: boom"))).toBe("boom");
  });
});
