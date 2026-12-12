import { describe, expect, it } from "vitest";

import { cohortStatus, formatRoiBps, toTermsHash } from "../../../lib/economy/cohorts";

describe("cohort helpers", () => {
  it("keeps a bytes32 as is and hashes free text", () => {
    const hash = `0x${"ab".repeat(32)}`;
    expect(toTermsHash(hash)).toBe(hash);
    expect(toTermsHash("terms v1")).toMatch(/^0x[0-9a-f]{64}$/);
    expect(toTermsHash("terms v1")).toBe(toTermsHash(" terms v1 "));
    expect(() => toTermsHash("  ")).toThrow(/terms/i);
  });

  it("formats ROI basis points", () => {
    expect(formatRoiBps(15000)).toBe("150%");
    expect(formatRoiBps(12550)).toBe("125.5%");
  });

  it("derives status", () => {
    expect(cohortStatus({ active: true, completed: false })).toBe("active");
    expect(cohortStatus({ active: false, completed: false })).toBe("inactive");
    expect(cohortStatus({ active: false, completed: true })).toBe("completed");
  });
});
