import {
  MANAGER_CAPABILITY_ROUTES,
  managerCapabilityRoutePath,
  type ManagerCapabilityRouteKey,
  type OverviewSectionKey
} from "./routes";

export type ManagerCapabilityMetadata = {
  key: ManagerCapabilityRouteKey;
  href: string;
  overviewSection: OverviewSectionKey;
  enabled: boolean;
  comingSoon: boolean;
  status: "operable" | "unavailable";
  requiredEvidence: string;
};

/** Derived from the route registry (`MANAGER_CAPABILITY_ROUTES`); never hand-set. */
export function getManagerCapabilityMetadata(key: ManagerCapabilityRouteKey): ManagerCapabilityMetadata {
  const entry = MANAGER_CAPABILITY_ROUTES[key];
  const operable = entry.status === "operable";
  return {
    key,
    href: managerCapabilityRoutePath(key),
    overviewSection: entry.overviewSection,
    enabled: operable,
    comingSoon: !operable,
    status: operable ? "operable" : "unavailable",
    requiredEvidence: entry.requiredEvidence
  };
}
