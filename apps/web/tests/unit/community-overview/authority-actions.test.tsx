import { describe, expect, it } from "vitest";

import { buildOverviewHeaderState } from "../../../hooks/useCommunityOverview";

describe("community overview authority actions", () => {
  it("keeps view parameters open to everyone and edit disabled when unauthorized", () => {
    const header = buildOverviewHeaderState({
      communityId: 1,
      displayName: "Community #1",
      health: "synced",
      canEdit: false
    });

    expect(header.actions.viewParameters.enabled).toBe(true);
    expect(header.actions.viewParameters.comingSoon).toBe(false);
    expect(header.actions.viewParameters.href).toBe("/communities/1/parameters");
    expect(header.actions.editParameters.enabled).toBe(false);
    expect(header.actions.editParameters.comingSoon).toBe(false);
    expect(header.actions.editParameters.href).toBe("/communities/1/parameters");
    expect(header.actions.valuableActions.enabled).toBe(true);
    expect(header.actions.valuableActions.comingSoon).toBe(false);
  });

  it("enables edit parameters when authorized", () => {
    const header = buildOverviewHeaderState({
      communityId: 1,
      displayName: "Community #1",
      health: "synced",
      canEdit: true
    });

    expect(header.actions.editParameters.enabled).toBe(true);
    expect(header.actions.editParameters.comingSoon).toBe(false);
  });
});
