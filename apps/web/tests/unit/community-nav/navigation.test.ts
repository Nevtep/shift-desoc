import { describe, expect, it } from "vitest";

import {
  COMMUNITY_NAV_SECTION_ORDER,
  buildCommunityNavigation,
  hasModule
} from "../../../lib/community-overview/navigation";

const A = "0x00000000000000000000000000000000000000a1" as const;
const ZERO = "0x0000000000000000000000000000000000000000" as const;

function item(nav: ReturnType<typeof buildCommunityNavigation>, key: string) {
  for (const section of nav) {
    const found = section.items.find((i) => i.key === key);
    if (found) return found;
  }
  throw new Error(`missing nav item ${key}`);
}

describe("community navigation model", () => {
  it("lists the six sections in the documented order", () => {
    const nav = buildCommunityNavigation(7, { requestHub: A });
    expect(nav.map((s) => s.key)).toEqual([
      "coordination",
      "governance",
      "members",
      "verification",
      "economy",
      "commerce"
    ]);
    expect(COMMUNITY_NAV_SECTION_ORDER).toEqual(nav.map((s) => s.key));
  });

  it("treats zero and missing addresses as an absent module", () => {
    expect(hasModule({ requestHub: A }, "requestHub")).toBe(true);
    expect(hasModule({ requestHub: ZERO }, "requestHub")).toBe(false);
    expect(hasModule({}, "requestHub")).toBe(false);
    expect(hasModule(null, "requestHub")).toBe(false);
  });

  it("links an implemented item when its module exists, community-scoped", () => {
    const nav = buildCommunityNavigation(7, { requestHub: A, draftsManager: A });
    expect(item(nav, "requests")).toMatchObject({ status: "available", href: "/communities/7/coordination/requests" });
    expect(item(nav, "drafts")).toMatchObject({ status: "available", href: "/communities/7/coordination/drafts" });
  });

  it("shows unavailable (no href) when the community lacks the module", () => {
    const nav = buildCommunityNavigation(7, { requestHub: A });
    expect(item(nav, "drafts")).toMatchObject({ status: "unavailable", href: null });
  });

  it("shows comingSoon (no href) for modules whose Manager route is not built yet", () => {
    const nav = buildCommunityNavigation(7, { marketplace: A });
    expect(item(nav, "marketplace")).toMatchObject({ status: "comingSoon", href: null });
  });

  it("reports loading for every item while modules are unknown", () => {
    const nav = buildCommunityNavigation(7, null);
    for (const section of nav) {
      for (const i of section.items) expect(i.href).toBeNull();
    }
    expect(item(nav, "requests").status).toBe("loading");
  });

  it("keeps the valuable actions route at its current path", () => {
    const nav = buildCommunityNavigation(7, { valuableActionRegistry: A });
    expect(item(nav, "valuableActions")).toMatchObject({ status: "available", href: "/community/7/valuable-actions" });
  });

  it("marks a section as having something to show only when some item is not unavailable", () => {
    const nav = buildCommunityNavigation(7, { requestHub: A });
    const coordination = nav.find((s) => s.key === "coordination")!;
    const commerce = nav.find((s) => s.key === "commerce")!;
    expect(coordination.visible).toBe(true);
    expect(commerce.visible).toBe(false);
  });
});
