import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { COMMUNITY_NAV_ITEMS } from "../../../lib/community-overview/navigation";

const appDir = path.resolve(__dirname, "../../../app");

function collectPageRoutes(dir: string, segments: string[] = []): string[] {
  const routes: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      routes.push(...collectPageRoutes(path.join(dir, entry.name), [...segments, entry.name]));
    } else if (entry.name === "page.tsx") {
      routes.push("/" + segments.filter((s) => !/^\(.*\)$/.test(s)).join("/"));
    }
  }
  return routes;
}

const pageMatchers = collectPageRoutes(appDir).map(
  (route) => new RegExp("^" + route.split("/").map((s) => (/^\[.+\]$/.test(s) ? "[^/]+" : s.replace(/[.*+?^${}()|\\]/g, "\\$&"))).join("/") + "$")
);

describe("community navigation route guard", () => {
  it.each(COMMUNITY_NAV_ITEMS.filter((item) => item.implemented).map((item) => [item.key, item] as const))(
    "%s is marked implemented and its route has a page file",
    (_key, item) => {
      const [pathname] = item.path(7).split("?");
      expect(pageMatchers.some((re) => re.test(pathname)), `no app page for ${pathname}`).toBe(true);
    }
  );

  it("matches nothing for a route with no page", () => {
    expect(pageMatchers.some((re) => re.test("/communities/7/verification/engagements"))).toBe(false);
  });
});
