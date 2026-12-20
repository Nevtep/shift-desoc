import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { COMMUNITY_NAV_ITEMS } from "../../../lib/community-overview/navigation";
import { buildOverviewRoutes } from "../../../lib/community-overview/routes";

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
  it.each(COMMUNITY_NAV_ITEMS.map((item) => [item.key, item] as const))(
    "%s route has a page file",
    (_key, item) => {
      const [pathname] = item.path(7).split("?");
      expect(pageMatchers.some((re) => re.test(pathname)), `no app page for ${pathname}`).toBe(true);
    }
  );

  it("matches nothing for a route with no page", () => {
    expect(pageMatchers.some((re) => re.test("/communities/7/verification/engagements"))).toBe(false);
  });

  it("has no placeholder route left in the app or lib sources", () => {
    const roots = [appDir, path.resolve(__dirname, "../../../lib")];
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name) && /status:\s*"placeholder"/.test(fs.readFileSync(full, "utf8"))) offenders.push(full);
      }
    };
    roots.forEach(walk);
    expect(offenders).toEqual([]);
  });

  it("has no global marketplace/housing sub-route placeholder pages", () => {
    for (const rel of ["marketplace/offers", "housing/reservations"]) {
      expect(fs.existsSync(path.join(appDir, rel))).toBe(false);
    }
  });
});

/**
 * Pages under /communities/[communityId] that are not nav items but are linked
 * from a documented parent page. Anything else is an orphan and fails below.
 */
const LINKED_FROM_PARENT: Record<string, string> = {
  "/communities/[communityId]": "community list (root of the scope)",
  "/communities/[communityId]/join": "community overview join call to action",
  "/communities/[communityId]/governance/handoff": "roles page link (Move to governance)",
  "/communities/[communityId]/governance/delayed-operations": "roles page link (Delayed operations)",
  "/communities/[communityId]/coordination/drafts/[draftId]": "drafts list rows",
  "/communities/[communityId]/economy/cohorts/[cohortId]": "investment rounds list rows",
  "/communities/[communityId]/coordination/drafts/new": "drafts list create button",
  "/communities/[communityId]/coordination/drafts/new/expert": "new draft wizard expert mode",
  "/communities/[communityId]/coordination/requests/[requestId]": "requests list rows",
  "/communities/[communityId]/coordination/requests/new": "requests list create button",
  "/communities/[communityId]/coordination/work-offers/new": "work offers list publish button",
  "/communities/[communityId]/coordination/work-offers/[moduleAddress]/[offerId]": "work offers list rows",
  "/communities/[communityId]/governance/proposals/[proposalId]": "proposals list rows",
  "/communities/[communityId]/governance/proposals/new": "proposals list create button",
  "/communities/[communityId]/members/[address]": "members list rows",
  "/communities/[communityId]/verifiers/[address]": "verifiers list rows",
  "/communities/[communityId]/commerce/marketplace/admin": "marketplace page admin link",
  "/communities/[communityId]/commerce/sanctions": "commerce hub link",
  "/communities/[communityId]/commerce/housing/admin": "housing page admin link"
};

function collectCommunityPages(dir: string, segments: string[] = []): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...collectCommunityPages(path.join(dir, entry.name), [...segments, entry.name]));
    else if (entry.name === "page.tsx") out.push("/communities/[communityId]" + (segments.length ? "/" + segments.join("/") : ""));
  }
  return out;
}

describe("community pages reachability guard", () => {
  const navPaths = new Set<string>(COMMUNITY_NAV_ITEMS.map((item) => item.path("[communityId]").split("?")[0]));
  const hubPaths = new Set<string>(Object.values(buildOverviewRoutes("[communityId]").tabs));
  const pages = collectCommunityPages(path.join(appDir, "communities", "[communityId]"));

  it.each(pages.map((p) => [p] as const))("%s is reachable from the nav, a hub tab or a documented parent", (page) => {
    const reachable = navPaths.has(page) || hubPaths.has(page) || page in LINKED_FROM_PARENT;
    expect(reachable, `orphan page ${page}: add it to the nav or document its parent link`).toBe(true);
  });

  it("does not keep stale documented parents for pages that no longer exist", () => {
    for (const key of Object.keys(LINKED_FROM_PARENT)) expect(pages).toContain(key);
  });

  it("links the verification landing, elections and investments from the nav or hub tabs", () => {
    expect(hubPaths.has("/communities/[communityId]/verification")).toBe(true);
    expect(navPaths.has("/communities/[communityId]/verification/elections")).toBe(true);
    expect(navPaths.has("/communities/[communityId]/economy/investments")).toBe(true);
  });
});
