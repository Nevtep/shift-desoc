import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CommunitySectionNavView } from "../../../components/communities/community-section-nav";
import { buildCommunityNavigation } from "../../../lib/community-overview/navigation";

const A = "0x00000000000000000000000000000000000000a1" as const;

describe("CommunitySectionNavView", () => {
  it("links available items and hides sections the community cannot support", () => {
    const sections = buildCommunityNavigation(7, { requestHub: A, draftsManager: A, governor: A });
    render(<CommunitySectionNavView communityId={7} sections={sections} currentPath="/communities/7/coordination/requests" />);

    const requests = screen.getByRole("link", { name: "Requests" });
    expect(requests).toHaveAttribute("href", "/communities/7/coordination/requests");
    expect(requests).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Proposals" })).toHaveAttribute("href", "/communities/7/governance/proposals");
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute("href", "/communities/7");
    expect(screen.queryByText("Commerce")).toBeNull();
  });

  it("shows coming-soon items as non-links and never renders unavailable ones", () => {
    const sections = [
      {
        key: "commerce" as const,
        visible: true,
        items: [
          { key: "marketplace", section: "commerce" as const, status: "comingSoon" as const, href: null },
          { key: "housing", section: "commerce" as const, status: "unavailable" as const, href: null }
        ]
      }
    ];
    render(<CommunitySectionNavView communityId={7} sections={sections} />);

    expect(screen.getByText(/Marketplace/)).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("link", { name: /Marketplace/ })).toBeNull();
    expect(screen.queryByText(/Housing/)).toBeNull();
  });
});
