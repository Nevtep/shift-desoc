import { describe, expect, it } from "vitest";

import { getManagerCapabilityMetadata } from "../../../lib/community-overview/availability";
import { MANAGER_CAPABILITY_ROUTES, MANAGER_CAPABILITY_ROUTE_KEYS } from "../../../lib/community-overview/routes";

describe("manager capability availability", () => {
  it("derives enabled/comingSoon/status from the route registry only", () => {
    for (const key of Object.values(MANAGER_CAPABILITY_ROUTE_KEYS)) {
      const meta = getManagerCapabilityMetadata(key);
      const operable = MANAGER_CAPABILITY_ROUTES[key].status === "operable";
      expect(meta.enabled).toBe(operable);
      expect(meta.comingSoon).toBe(!operable);
      expect(meta.status).toBe(operable ? "operable" : "unavailable");
    }
  });

  it("keeps placeholder routes disabled", () => {
    expect(getManagerCapabilityMetadata("marketplaceOffers")).toMatchObject({
      href: "/marketplace/offers",
      enabled: false,
      comingSoon: true,
      status: "unavailable"
    });
  });
});
