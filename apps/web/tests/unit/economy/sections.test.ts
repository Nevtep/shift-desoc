import { describe, expect, it } from "vitest";

import { ECONOMY_SECTIONS, isSectionDeployed } from "../../../lib/economy/sections";

const cohorts = ECONOMY_SECTIONS.find((s) => s.key === "cohorts")!;
const addr = "0x1111111111111111111111111111111111111111" as const;
const zero = "0x0000000000000000000000000000000000000000" as const;

describe("economy sections", () => {
  it("is deployed only when every required module has a non-zero address", () => {
    expect(isSectionDeployed(cohorts, null)).toBe(false);
    expect(isSectionDeployed(cohorts, { cohortRegistry: addr })).toBe(false);
    expect(isSectionDeployed(cohorts, { cohortRegistry: addr, investmentCohortManager: zero })).toBe(false);
    expect(isSectionDeployed(cohorts, { cohortRegistry: addr, investmentCohortManager: addr })).toBe(true);
  });

  it("builds community-scoped paths", () => {
    expect(cohorts.path(7)).toBe("/communities/7/economy/cohorts");
  });
});
