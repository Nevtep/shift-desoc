import { describe, expect, it } from "vitest";

import { evaluateSubmitEligibility } from "../../../../lib/engagements/submit-eligibility";

describe("evaluateSubmitEligibility mirrors Engagements.submit", () => {
  it("allows when no cooldown and under the concurrent limit", () => {
    expect(evaluateSubmitEligibility({ nextAllowed: 0n, nowSec: 100n, active: 0n, maxConcurrent: 1n })).toEqual({ ok: true });
  });

  it("blocks during cooldown and exposes when it ends", () => {
    expect(evaluateSubmitEligibility({ nextAllowed: 500n, nowSec: 100n, active: 0n, maxConcurrent: 1n })).toEqual({
      ok: false,
      reason: "cooldown",
      until: 500n
    });
  });

  it("allows exactly at the cooldown boundary (contract uses block.timestamp < nextAllowed)", () => {
    expect(evaluateSubmitEligibility({ nextAllowed: 100n, nowSec: 100n, active: 0n, maxConcurrent: 1n })).toEqual({ ok: true });
  });

  it("blocks when active engagements reach maxConcurrent", () => {
    expect(evaluateSubmitEligibility({ nextAllowed: 0n, nowSec: 100n, active: 2n, maxConcurrent: 2n })).toEqual({
      ok: false,
      reason: "concurrent",
      active: 2n,
      max: 2n
    });
  });

  it("cooldown wins when both apply (same order as the contract)", () => {
    const r = evaluateSubmitEligibility({ nextAllowed: 500n, nowSec: 100n, active: 5n, maxConcurrent: 1n });
    expect(r).toMatchObject({ ok: false, reason: "cooldown" });
  });
});
