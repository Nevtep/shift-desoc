import { describe, expect, it } from "vitest";

import nextConfig from "../../../next.config.mjs";

describe("legacy route redirects", () => {
  it("forwards global list routes carrying communityId to the community-scoped page", async () => {
    const redirects = await nextConfig.redirects();
    const byDestination = Object.fromEntries(redirects.map((r: { source: string; destination: string }) => [r.source, r.destination]));
    expect(byDestination["/requests"]).toBe("/communities/:communityId/coordination/requests");
    expect(byDestination["/drafts"]).toBe("/communities/:communityId/coordination/drafts");
    expect(byDestination["/governance/proposals"]).toBe("/communities/:communityId/governance/proposals");
    for (const r of redirects) expect(r.has[0]).toMatchObject({ type: "query", key: "communityId" });
  });
});
