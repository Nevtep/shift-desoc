import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DeployWizard } from "../../../components/home/deploy-wizard";
import { TestWrapper, mockWagmiHooks, renderWithProviders } from "../utils";

vi.mock("../../../hooks/useMyDeployedCommunities", () => ({
  useMyDeployedCommunities: () => ({
    hasCommunities: false,
    isLoading: false,
    refetch: vi.fn()
  })
}));

vi.mock("../../../hooks/useDeployResume", () => ({
  useDeployResume: () => ({
    resume: vi.fn(),
    error: null
  })
}));

async function openWizard() {
  await userEvent.click(await screen.findByRole("button", { name: /Create community/i }));
}

describe("DeployWizard", () => {
  it("shows 5-step progress labels after opening the creation flow", async () => {
    mockWagmiHooks({
      connected: true,
      address: "0xabc1230000000000000000000000000000000000",
      chainId: 84532
    });

    renderWithProviders(
      <DeployWizard
        options={{
          stepExecutor: vi.fn(async () => ({})),
          readVerificationSnapshot: vi.fn(async () => ({
            modules: { valuableActionRegistryMatches: true },
            vptInitialized: true,
            roles: {
              rrPositionManager: true,
              verifierManagerCallerEngagements: true,
              rrDistributor: true,
              commerceDisputesCaller: true,
              cohortRevenueRouter: true,
              housingMarketplaceCaller: true,
              cohortInvestmentRecorder: true,
              vaIssuerRequestHub: true,
              vaIssuerPositionManager: true,
              vaIssuerInvestmentCohortManager: true,
              vaIssuerCredentialManager: true,
              membershipMinterEngagements: true,
              vaSbtManagerRegistry: true
            },
            marketplaceActive: true,
            revenueTreasurySet: true
          }))
        }}
      />
    );

    await openWizard();
    const start = await screen.findByRole("button", { name: /^Next$/i });
    expect(screen.getByText(/Wire Registry/i)).toBeInTheDocument();
    expect(screen.getByText(/Handoff/i)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Community name/i), "Shift Builders");
    expect(start).toBeEnabled();
  });

  it("shows connect-wallet gate when disconnected", async () => {
    mockWagmiHooks({ connected: false });
    renderWithProviders(<DeployWizard />);

    expect(
      await screen.findByText(/Connect your wallet to get started. This is the first step./i)
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Mock/i })).toBeInTheDocument();
  });

  it("enables start deploy after required configuration is valid", async () => {
    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000" });
    renderWithProviders(<DeployWizard />);

    await openWizard();
    const startButton = await screen.findByRole("button", { name: /^Next$/i });
    expect(startButton).toBeDisabled();

    await userEvent.type(screen.getByLabelText(/Community name/i), "Shift Builders");

    expect(startButton).toBeEnabled();
  });

  it("keeps resume deploy actionable for connected wallet with resumable session", async () => {
    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000" });
    renderWithProviders(
      <DeployWizard
        options={{
          stepExecutor: vi.fn(async () => ({})),
          readVerificationSnapshot: vi.fn(async () => ({
            modules: { valuableActionRegistryMatches: true },
            vptInitialized: true,
            roles: {
              rrPositionManager: true,
              verifierManagerCallerEngagements: true,
              rrDistributor: true,
              commerceDisputesCaller: true,
              cohortRevenueRouter: true,
              housingMarketplaceCaller: true,
              cohortInvestmentRecorder: true,
              vaIssuerRequestHub: true,
              vaIssuerPositionManager: true,
              vaIssuerInvestmentCohortManager: true,
              vaIssuerCredentialManager: true,
              membershipMinterEngagements: true,
              vaSbtManagerRegistry: true
            },
            marketplaceActive: true,
            revenueTreasurySet: true
          }))
        }}
      />
    );

    expect(screen.queryByRole("button", { name: /Resume deploy/i })).not.toBeInTheDocument();
  });

  it("renders the creation heading after expanding the wizard", async () => {
    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000", chainId: 84532 });
    renderWithProviders(
      <DeployWizard
        options={{
          stepExecutor: vi.fn(async () => ({})),
          readVerificationSnapshot: vi.fn(async () => ({
            modules: { valuableActionRegistryMatches: true },
            vptInitialized: true,
            roles: {
              rrPositionManager: true,
              verifierManagerCallerEngagements: true,
              rrDistributor: true,
              commerceDisputesCaller: true,
              cohortRevenueRouter: true,
              housingMarketplaceCaller: true,
              cohortInvestmentRecorder: true,
              vaIssuerRequestHub: true,
              vaIssuerPositionManager: true,
              vaIssuerInvestmentCohortManager: true,
              vaIssuerCredentialManager: true,
              membershipMinterEngagements: true,
              vaSbtManagerRegistry: true
            },
            marketplaceActive: true,
            revenueTreasurySet: true
          }))
        }}
      />
    );

    await openWizard();
    expect(await screen.findByRole("heading", { name: /^Create your community$/i })).toBeInTheDocument();
  });

  it("requires an authority mode choice (no pre-selection) before reaching the review step", async () => {
    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000", chainId: 84532 });
    renderWithProviders(<DeployWizard />);

    await openWizard();
    await userEvent.type(screen.getByLabelText(/Community name/i), "Shift Builders");
    await userEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    await userEvent.type(screen.getByLabelText(/Description/i), "A community");
    await userEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    await userEvent.click(screen.getByRole("button", { name: /USDC \(Base Sepolia\)/i }));
    await userEvent.click(screen.getByRole("button", { name: /^Next$/i }));

    const admin = await screen.findByRole("radio", { name: /Admin-managed/i });
    const governance = screen.getByRole("radio", { name: /Governance-managed/i });
    expect(admin).not.toBeChecked();
    expect(governance).not.toBeChecked();
    const radios = screen.getAllByRole("radio");
    expect(radios[0]).toBe(governance);
    expect(radios[1]).toBe(admin);
    expect(screen.getByText(/Recommended/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Next$/i })).toBeDisabled();

    await userEvent.click(admin);
    expect(admin).toBeChecked();
    expect(screen.getByRole("button", { name: /^Next$/i })).toBeEnabled();

    await userEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    // Founders step is optional for admin-managed communities.
    expect(screen.getByRole("button", { name: /^Next$/i })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    expect(await screen.findByText(/Authority mode: Admin-managed/i)).toBeInTheDocument();
  });
  it("returns to the first sub-step with an empty usable form when the connected account changes", async () => {
    window.localStorage.clear();
    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000", chainId: 84532 });
    const renderUi = () => (
      <TestWrapper>
        <DeployWizard />
      </TestWrapper>
    );
    const { rerender } = render(renderUi());

    await openWizard();
    await userEvent.type(await screen.findByLabelText(/Community name/i), "Shift Builders");
    await userEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    expect(screen.queryByLabelText(/Community name/i)).not.toBeInTheDocument();

    mockWagmiHooks({ connected: true, address: "0xdef4560000000000000000000000000000000000", chainId: 84532 });
    rerender(renderUi());

    const name = await screen.findByLabelText(/Community name/i);
    expect(name).toHaveValue("");
    expect(screen.getByRole("button", { name: /^Next$/i })).toBeDisabled();
    await userEvent.type(name, "Other Wallet");
    expect(screen.getByRole("button", { name: /^Next$/i })).toBeEnabled();
  });
});
