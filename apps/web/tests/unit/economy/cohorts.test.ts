import { describe, expect, it } from "vitest";

import { cohortCaps, cohortStatus, formatCohortAmount, formatRecoveryTarget, toTermsHash } from "../../../lib/economy/cohorts";

describe("cohort helpers", () => {
  it("keeps a bytes32 as is and hashes free text", () => {
    const hash = `0x${"ab".repeat(32)}`;
    expect(toTermsHash(hash)).toBe(hash);
    expect(toTermsHash("terms v1")).toMatch(/^0x[0-9a-f]{64}$/);
    expect(toTermsHash("terms v1")).toBe(toTermsHash(" terms v1 "));
    expect(() => toTermsHash("  ")).toThrow(/terms/i);
  });

  it("formats the recovery target in basis points", () => {
    expect(formatRecoveryTarget(15000)).toBe("150%");
    expect(formatRecoveryTarget(12550)).toBe("125.5%");
  });

  it("derives status", () => {
    expect(cohortStatus({ active: true, completed: false })).toBe("active");
    expect(cohortStatus({ active: false, completed: false })).toBe("inactive");
    expect(cohortStatus({ active: false, completed: true })).toBe("completed");
  });

  it("lists only the caps that are present", () => {
    expect(cohortCaps({}, 6)).toEqual([]);
    expect(cohortCaps({ maxInvestors: null, minInvestment: null }, 6)).toEqual([]);
    expect(cohortCaps({ maxInvestors: 10, minInvestment: "1500000", maxTotalRaise: "100000000", startAt: 1_700_000_000 }, 6)).toEqual([
      { key: "maxInvestors", value: "10" },
      { key: "minInvestment", value: "1.5" },
      { key: "maxTotalRaise", value: "100" },
      { key: "startAt", value: "2023-11-14" },
    ]);
    // unreadable decimals: raw base units, never a guessed scale
    expect(cohortCaps({ minInvestment: "1500000" }, null)).toEqual([{ key: "minInvestment", value: "1500000" }]);
  });

  it("formats indexed base-unit totals with the token decimals, and leaves them raw when decimals or the value are unknown", () => {
    expect(formatCohortAmount("1500000", 6)).toBe("1.5");
    expect(formatCohortAmount("0", 6)).toBe("0");
    expect(formatCohortAmount("1500000", null)).toBe("1500000");
    expect(formatCohortAmount("n/a", 6)).toBe("n/a");
  });
});
