import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const ME = "0x00000000000000000000000000000000000000A1";

vi.mock("wagmi", async () => {
  const actual = await vi.importActual<typeof import("wagmi")>("wagmi");
  return {
    ...actual,
    useAccount: () => ({ status: "connected", address: ME }),
    useBalance: () => ({ data: undefined }),
    useChainId: () => 84532
  };
});
vi.mock("../../hooks/useMyDeployedCommunities", () => ({
  useMyDeployedCommunities: () => ({ communityIds: [], hasCommunities: false, isLoading: false, readError: "Set NEXT_PUBLIC_RPC_X", refetch: vi.fn() })
}));
vi.mock("../../hooks/useGraphQLQuery", () => ({
  useGraphQLQuery: () => ({ data: undefined, isLoading: false, isError: false })
}));
vi.mock("./wallet-sbt-summary", () => ({ WalletSbtSummary: () => null }));

import { ProfileOverview } from "./profile-overview";
import { renderWithProviders } from "../../tests/unit/utils";

describe("ProfileOverview public profile link", () => {
  it("links the connected wallet's own page to its public profile (additive, lowercase address)", () => {
    renderWithProviders(
      <ProfileOverview allowlistProfileId="p" allowlistGeneratedAt="2026-01-01T00:00:00Z" allowlistTargetCount={1} allowlistSignatureCount={1} />
    );
    expect(screen.getByRole("link", { name: "View my public profile" })).toHaveAttribute("href", `/profile/${ME.toLowerCase()}`);
    expect(screen.getByText("Set NEXT_PUBLIC_RPC_X")).toBeInTheDocument();
  });
});
