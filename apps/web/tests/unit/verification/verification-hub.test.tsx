import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const modules = vi.hoisted(() => ({ value: {} as Record<string, string>, loading: false }));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ modules: modules.loading ? null : modules.value, isLoading: modules.loading })
}));
vi.mock("wagmi", async (orig) => ({ ...(await orig<typeof import("wagmi")>()), useChainId: () => 84532 }));

import { VerificationHub } from "../../../components/verification/verification-hub";
import { renderWithProviders } from "../utils";

const A = "0x00000000000000000000000000000000000000a1";

describe("VerificationHub", () => {
  it("links every deployed verification surface with its community-scoped route", () => {
    modules.loading = false;
    modules.value = {
      valuableActionRegistry: A, engagementsManager: A, verifierManager: A,
      verifierElection: A, credentialManager: A, positionManager: A
    };
    renderWithProviders(<VerificationHub communityId={7} />);
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual([
      "/community/7/valuable-actions",
      "/engagements?communityId=7",
      "/communities/7/verifiers",
      "/communities/7/credentials",
      "/communities/7/verification/elections",
      "/communities/7/positions"
    ]);
  });

  it("does not link surfaces whose module is not deployed", () => {
    modules.loading = false;
    modules.value = { verifierManager: A };
    renderWithProviders(<VerificationHub communityId={7} />);
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/communities/7/verifiers"]);
  });
});
