import type { CommunityModules } from "../../hooks/useCommunityModules";

export type EconomySectionKey = "cohorts" | "investments" | "revenue" | "treasury" | "token";

export type EconomySection = {
  key: EconomySectionKey;
  /** Module address keys that must be deployed for the surface to be operable. */
  requires: Array<keyof CommunityModules>;
  path: (communityId: number) => string;
};

export const ECONOMY_SECTIONS: EconomySection[] = [
  { key: "cohorts", requires: ["cohortRegistry", "investmentCohortManager"], path: (id) => `/communities/${id}/economy/cohorts` },
  { key: "investments", requires: ["investmentCohortManager"], path: (id) => `/communities/${id}/economy/investments` },
  { key: "revenue", requires: ["revenueRouter"], path: (id) => `/communities/${id}/economy/revenue` },
  { key: "treasury", requires: ["treasuryAdapter"], path: (id) => `/communities/${id}/economy/treasury` },
  { key: "token", requires: ["communityToken"], path: (id) => `/communities/${id}/economy/token` },
];

const ZERO = "0x0000000000000000000000000000000000000000";

export function isSectionDeployed(section: EconomySection, modules: CommunityModules | null): boolean {
  if (!modules) return false;
  return section.requires.every((key) => {
    const value = modules[key];
    return Boolean(value) && value !== ZERO;
  });
}
