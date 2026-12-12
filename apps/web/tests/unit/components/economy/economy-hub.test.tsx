import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("wagmi", () => ({ useChainId: () => 84532 }));
vi.mock("../../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({
    isLoading: false,
    modules: {
      cohortRegistry: "0x1111111111111111111111111111111111111111",
      investmentCohortManager: "0x2222222222222222222222222222222222222222",
      revenueRouter: "0x0000000000000000000000000000000000000000",
    },
  }),
}));

import { EconomyHub } from "../../../../components/economy/economy-hub";

describe("EconomyHub", () => {
  it("links deployed surfaces and marks missing modules as not deployed", () => {
    render(<EconomyHub communityId={4} />);
    expect(screen.getByTestId("economy-status-cohorts").textContent).toMatch(/Desplegado|Deployed/);
    expect(screen.getByTestId("economy-status-revenue").textContent).toMatch(/No desplegado|Not deployed/);
    expect(screen.getByTestId("economy-status-treasury").textContent).toMatch(/No desplegado|Not deployed/);
    const links = screen.getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toContain("/communities/4/economy/cohorts");
    expect(links.map((l) => l.getAttribute("href"))).not.toContain("/communities/4/economy/revenue");
  });
});
