import { describe, expect, it } from "vitest";

import nextConfig from "../../../next.config.mjs";

type Redirect = { source: string; destination: string; has?: Array<Record<string, unknown>> };

describe("legacy route redirects", () => {
  it("forwards global list routes carrying communityId to the community-scoped page", async () => {
    const redirects = (await nextConfig.redirects()) as Redirect[];
    const byDestination = Object.fromEntries(redirects.map((r) => [r.source, r.destination]));
    expect(byDestination["/requests"]).toBe("/communities/:communityId/coordination/requests");
    expect(byDestination["/drafts"]).toBe("/communities/:communityId/coordination/drafts");
    expect(byDestination["/governance/proposals"]).toBe("/communities/:communityId/governance/proposals");
    for (const r of redirects.filter((r) => r.has)) expect(r.has![0]).toMatchObject({ type: "query", key: "communityId" });
  });

  it("forwards global marketplace and housing with communityId to the scoped commerce page", async () => {
    const redirects = (await nextConfig.redirects()) as Redirect[];
    const byDestination = Object.fromEntries(redirects.filter((r) => r.has).map((r) => [r.source, r.destination]));
    expect(byDestination["/marketplace"]).toBe("/communities/:communityId/commerce/marketplace");
    expect(byDestination["/housing"]).toBe("/communities/:communityId/commerce/housing");
  });

  it("sends the retired global offer and reservation routes to their community picker", async () => {
    const redirects = (await nextConfig.redirects()) as Redirect[];
    const byDestination = Object.fromEntries(redirects.filter((r) => !r.has).map((r) => [r.source, r.destination]));
    expect(byDestination["/marketplace/:path+"]).toBe("/marketplace");
    expect(byDestination["/housing/:path+"]).toBe("/housing");
  });
});
