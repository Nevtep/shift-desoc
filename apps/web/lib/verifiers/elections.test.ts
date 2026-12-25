import { describe, expect, it } from "vitest";

import { describeSetUpdate, type SetUpdateDto } from "./elections";

const base: SetUpdateDto = { id: "a", verifierCount: "5", totalPower: "500", reasonCid: "bafy", txHash: "0x1", blockNumber: "10", occurredAt: "2026-01-01T00:00:00.000Z", current: true, countDelta: 2 };

describe("describeSetUpdate", () => {
  it("summarises count, power and growth", () => {
    expect(describeSetUpdate(base)).toBe("5 verifiers · total power 500 · +2 vs previous set");
  });
  it("handles a shrinking set, an unchanged set and the first set", () => {
    expect(describeSetUpdate({ ...base, countDelta: -1 })).toContain("-1 vs previous set");
    expect(describeSetUpdate({ ...base, countDelta: 0 })).toContain("no change in size");
    expect(describeSetUpdate({ ...base, current: false, countDelta: null })).toBe("5 verifiers · total power 500");
  });
  it("is singular for one verifier", () => {
    expect(describeSetUpdate({ ...base, verifierCount: "1", countDelta: null })).toMatch(/^1 verifier ·/);
  });
});
