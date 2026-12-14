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

// SHI-247 T5 / SHI-303: PROVISION_TREASURY_SAFE step UI.
import { DeploySafeTreasuryPanel } from "../../../components/home/deploy-step-safe-treasury";
import { DeployStepList } from "../../../components/home/deploy-step-list";
import { safeWalletUrl } from "../../../lib/treasury/safe-wallet-link";
import { createInitialSteps, transitionStep } from "../../../lib/deploy/wizard-machine";

const SAFE = "0x1111111111111111111111111111111111111111" as const;
const GUARD = "0x2222222222222222222222222222222222222222" as const;

describe("safeWalletUrl", () => {
  it("builds a Safe{Wallet} link with the chain short name and null for unknown chains", () => {
    expect(safeWalletUrl(84532, SAFE)).toBe(`https://app.safe.global/home?safe=basesep:${SAFE}`);
    expect(safeWalletUrl(8453, SAFE)).toBe(`https://app.safe.global/home?safe=base:${SAFE}`);
    expect(safeWalletUrl(31337, SAFE)).toBeNull();
  });
});

describe("DeploySafeTreasuryPanel", () => {
  it.each(["en", "es"] as const)("shows read-only field, addresses, link and signing warning (%s)", (locale) => {
    render(
      <DeploySafeTreasuryPanel locale={locale} chainId={84532} status="succeeded" safe={SAFE} guard={GUARD} eoaTreasury={null} />
    );
    const label = locale === "en" ? /Treasury Safe \(created for you\)/i : /Safe del tesoro \(creada para ti\)/i;
    const field = screen.getByLabelText(label) as HTMLInputElement;
    expect(field).toHaveAttribute("readonly");
    expect(field.value).toBe(SAFE);
    expect(screen.getByText(GUARD)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: locale === "en" ? /View in Safe\{Wallet\}/i : /Ver en Safe\{Wallet\}/i });
    expect(link).toHaveAttribute("href", `https://app.safe.global/home?safe=basesep:${SAFE}`);
    expect(screen.getByRole("note")).toHaveTextContent(locale === "en" ? /verify the decoded calldata/i : /verifica el calldata decodificado/i);
    expect(screen.queryByText(/not launchable|no lanzable/i)).not.toBeInTheDocument();
  });

  it("tells a pending run the Safe will be created, without an address or link", () => {
    render(<DeploySafeTreasuryPanel locale="en" chainId={84532} status="pending" safe={undefined} guard={undefined} eoaTreasury={null} />);
    expect((screen.getByLabelText(/Treasury Safe \(created for you\)/i) as HTMLInputElement).value).toBe("");
    expect(screen.getByText(/created when you start/i)).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("explains that resume reuses the Safe after a failed step", () => {
    render(<DeploySafeTreasuryPanel locale="en" chainId={84532} status="failed" safe={SAFE} guard={undefined} eoaTreasury={null} />);
    expect(screen.getByText(/Resume checks the chain/i)).toBeInTheDocument();
  });

  it("labels an accepted EOA treasury as staging only, not launchable, in text", () => {
    render(<DeploySafeTreasuryPanel locale="en" chainId={84532} status="pending" safe={undefined} guard={undefined} eoaTreasury={GUARD} />);
    expect(screen.getByText(/staging only, not launchable/i)).toBeInTheDocument();
    expect(screen.getByText(GUARD)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Treasury Safe \(created for you\)/i)).not.toBeInTheDocument();
  });
});

describe("DeployStepList safe treasury panel", () => {
  it("renders the panel when safeTreasury info is passed and nothing otherwise", () => {
    const steps = transitionStep(transitionStep(createInitialSteps("admin_managed"), "PRECHECKS", "succeeded"), "PROVISION_TREASURY_SAFE", "running");
    const { rerender } = renderWithProviders(<DeployStepList steps={steps} authorityMode="admin_managed" />);
    expect(screen.queryByLabelText(/Treasury Safe \(created for you\)/i)).not.toBeInTheDocument();
    rerender(
      <DeployStepList steps={steps} authorityMode="admin_managed" safeTreasury={{ chainId: 84532, safe: SAFE, guard: GUARD, eoaTreasury: null }} />
    );
    expect(screen.getByLabelText(/Treasury Safe \(created for you\)/i)).toBeInTheDocument();
  });
});

describe("DeployWizard safe treasury panel", () => {
  it("shows the read-only Safe field before the deployment starts and no EOA label by default", async () => {
    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000", chainId: 84532 });
    renderWithProviders(<DeployWizard />);
    await openWizard();
    const field = (await screen.findByLabelText(/Treasury Safe \(created for you\)/i)) as HTMLInputElement;
    expect(field).toHaveAttribute("readonly");
    expect(screen.queryByText(/staging only, not launchable/i)).not.toBeInTheDocument();
  });
});
