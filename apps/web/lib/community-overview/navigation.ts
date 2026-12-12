import type { CommunityModules } from "../../hooks/useCommunityModules";
import { ZERO_ADDRESS } from "./constants";
import { communityBasePath, communityValuableActionsPath } from "./routes";

/**
 * Single source of truth for the in-community navigation (SHI-213).
 *
 * To add a Manager page: flip `implemented` to true on its item (or add a new
 * item), and give it a `path` builder when it does not live under
 * `/communities/[id]/<section>/...`. The route guard test fails when an
 * implemented item points to a route without a page file under `app/`. The item is shown as a link only when the
 * community actually has the modules in `requires`; otherwise it renders as
 * "unavailable" so there are no dead links.
 */
export const COMMUNITY_NAV_SECTION_ORDER = [
  "coordination",
  "governance",
  "members",
  "verification",
  "economy",
  "commerce"
] as const;

export type CommunityNavSectionKey = (typeof COMMUNITY_NAV_SECTION_ORDER)[number];

export type CommunityNavItemStatus = "available" | "unavailable" | "comingSoon" | "loading";

type NavItemDefinition = {
  key: string;
  section: CommunityNavSectionKey;
  /** Module addresses (all required) that the community must have for this item to make sense. */
  requires: Array<keyof CommunityModules>;
  /** True once the Manager route exists. */
  implemented: boolean;
  path: (communityId: number | string) => string;
};

const scoped = (suffix: string) => (communityId: number | string) => `${communityBasePath(communityId)}${suffix}`;

export const COMMUNITY_NAV_ITEMS: NavItemDefinition[] = [
  { key: "requests", section: "coordination", requires: ["requestHub"], implemented: true, path: scoped("/coordination/requests") },
  { key: "drafts", section: "coordination", requires: ["draftsManager"], implemented: true, path: scoped("/coordination/drafts") },

  { key: "proposals", section: "governance", requires: ["governor"], implemented: true, path: scoped("/governance/proposals") },
  { key: "roles", section: "governance", requires: ["accessManager"], implemented: true, path: scoped("/governance/roles") },
  { key: "votingPower", section: "governance", requires: ["governor", "membershipToken"], implemented: true, path: scoped("/governance/voting-power") },
  { key: "settings", section: "governance", requires: [], implemented: true, path: scoped("/settings") },
  { key: "parameters", section: "governance", requires: ["paramController"], implemented: true, path: scoped("/parameters") },

  { key: "members", section: "members", requires: ["credentialManager"], implemented: true, path: scoped("/members") },
  { key: "invitations", section: "members", requires: ["credentialManager"], implemented: true, path: scoped("/members/invitations") },

  { key: "valuableActions", section: "verification", requires: ["valuableActionRegistry"], implemented: true, path: communityValuableActionsPath },
  { key: "engagements", section: "verification", requires: ["engagementsManager"], implemented: true, path: (id) => `/engagements?communityId=${id}` },
  { key: "verifiers", section: "verification", requires: ["verifierManager"], implemented: true, path: scoped("/verifiers") },
  { key: "credentials", section: "verification", requires: ["credentialManager"], implemented: true, path: scoped("/credentials") },
  { key: "positions", section: "verification", requires: ["positionManager"], implemented: true, path: scoped("/positions") },

  { key: "cohorts", section: "economy", requires: ["cohortRegistry"], implemented: true, path: scoped("/economy/cohorts") },
  { key: "revenue", section: "economy", requires: ["revenueRouter"], implemented: true, path: scoped("/economy/revenue") },
  { key: "treasury", section: "economy", requires: ["treasuryAdapter"], implemented: true, path: scoped("/economy/treasury") },
  { key: "token", section: "economy", requires: ["communityToken"], implemented: true, path: scoped("/economy/token") },

  { key: "marketplace", section: "commerce", requires: ["marketplace"], implemented: true, path: scoped("/commerce/marketplace") },
  { key: "housing", section: "commerce", requires: ["housingManager"], implemented: true, path: scoped("/commerce/housing") },
  { key: "disputes", section: "commerce", requires: ["commerceDisputes"], implemented: true, path: scoped("/commerce/disputes") },
  { key: "projects", section: "commerce", requires: ["projectFactory"], implemented: true, path: scoped("/projects") }
];

export type CommunityNavItem = {
  key: string;
  section: CommunityNavSectionKey;
  status: CommunityNavItemStatus;
  /** Present only when the item is a real, reachable link. */
  href: string | null;
};

export type CommunityNavSection = {
  key: CommunityNavSectionKey;
  items: CommunityNavItem[];
  /** False when every item is unavailable for this community (hide the section header). */
  visible: boolean;
};

export function hasModule(modules: CommunityModules | null | undefined, key: keyof CommunityModules): boolean {
  const value = modules?.[key];
  return typeof value === "string" && value.toLowerCase() !== ZERO_ADDRESS;
}

function resolveItem(
  definition: NavItemDefinition,
  communityId: number | string,
  modules: CommunityModules | null | undefined
): CommunityNavItem {
  const base = { key: definition.key, section: definition.section };
  if (!modules) return { ...base, status: "loading", href: null };
  if (!definition.requires.every((moduleKey) => hasModule(modules, moduleKey))) {
    return { ...base, status: "unavailable", href: null };
  }
  if (!definition.implemented) return { ...base, status: "comingSoon", href: null };
  return { ...base, status: "available", href: definition.path(communityId) };
}

export function buildCommunityNavigation(
  communityId: number | string,
  modules: CommunityModules | null | undefined
): CommunityNavSection[] {
  return COMMUNITY_NAV_SECTION_ORDER.map((section) => {
    const items = COMMUNITY_NAV_ITEMS.filter((item) => item.section === section).map((item) =>
      resolveItem(item, communityId, modules)
    );
    return { key: section, items, visible: items.some((item) => item.status !== "unavailable") };
  });
}
