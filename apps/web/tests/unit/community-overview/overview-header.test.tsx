import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { OverviewHeader } from "../../../components/communities/overview/overview-header";
import { buildOverviewHeaderState } from "../../../hooks/useCommunityOverview";
import { getI18n } from "../../../lib/i18n";

describe("OverviewHeader", () => {
  it("links every shipped action and shows no coming-soon copy", () => {
    const header = buildOverviewHeaderState({ communityId: 4, displayName: "C", health: "synced", canEdit: true });
    render(<OverviewHeader header={header} />);

    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual([
      "/community/4/valuable-actions",
      "/communities/4/verifiers",
      "/communities/4/verification/elections",
      "/communities/4/credentials",
      "/communities/4/positions",
      "/communities/4/parameters",
      "/communities/4/parameters"
    ]);
    expect(screen.queryByText(/coming soon|próximamente/i)).toBeNull();
  });

  it("disables edit parameters without coming-soon copy when the viewer cannot edit", () => {
    const header = buildOverviewHeaderState({ communityId: 4, displayName: "C", health: "synced", canEdit: false });
    render(<OverviewHeader header={header} />);
    const t = getI18n().overviewHeader;

    expect(screen.getByRole("button", { name: t.editParameters })).toBeDisabled();
    expect(screen.queryByText(/coming soon|próximamente/i)).toBeNull();
  });

  it("has the same overview header keys in both locales", () => {
    expect(Object.keys(getI18n("es").overviewHeader).sort()).toEqual(Object.keys(getI18n("en").overviewHeader).sort());
  });
});
