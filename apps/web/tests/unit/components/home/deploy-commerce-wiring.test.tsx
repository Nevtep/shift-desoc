import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DeployConfigSteps } from "../../../../components/home/deploy-config-steps";
import { DeployStepList } from "../../../../components/home/deploy-step-list";
import { createDefaultDeploymentConfig, validateDeploymentConfig, type CommunityDeploymentConfig } from "../../../../lib/deploy/config";
import { createInitialSteps, transitionStep } from "../../../../lib/deploy/wizard-machine";
import { mockWagmiHooks, renderWithProviders, TestWrapper } from "../../utils";

const ARBITRATOR = "0x3333333333333333333333333333333333333333";

vi.mock("../../../../lib/deploy/stable-tokens", () => ({
  getStableTokenOptions: () => [{ label: "USDC", address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" }]
}));

function configureRunning() {
  let steps = createInitialSteps("admin_managed");
  for (const key of ["PRECHECKS", "PROVISION_TREASURY_SAFE", "DEPLOY_STACK"] as const) {
    steps = transitionStep(steps, key, "succeeded");
  }
  return transitionStep(steps, "CONFIGURE_ACCESS_PERMISSIONS", "running");
}

function Host({ onValue }: { onValue: (v: CommunityDeploymentConfig) => void }) {
  const [value, setValue] = useState(() => createDefaultDeploymentConfig());
  onValue(value);
  return (
    <DeployConfigSteps
      value={value}
      validationErrors={validateDeploymentConfig(value).errors}
      onChange={setValue}
      preflight={null}
      runPreflight={async () => null}
    />
  );
}

describe("commerce wiring in the deploy wizard (SHI-295)", () => {
  beforeEach(() => {
    mockWagmiHooks({ connected: true, chainId: 84532 });
  });

  it("lists the commerce transactions, with the arbitrator only when one is configured", () => {
    const { unmount } = renderWithProviders(<DeployStepList steps={configureRunning()} authorityMode="admin_managed" />);
    expect(screen.getByText("RevenueRouter.setSupportedToken")).toBeInTheDocument();
    expect(screen.getByText("CommerceDisputes.setDisputeReceiver")).toBeInTheDocument();
    expect(screen.queryByText("CommerceDisputes.setArbitrator")).not.toBeInTheDocument();
    unmount();

    const { unmount: unmountCommerce } = renderWithProviders(
      <DeployStepList steps={configureRunning()} authorityMode="admin_managed" hasArbitrator />
    );
    expect(screen.getByText("CommerceDisputes.setArbitrator")).toBeInTheDocument();
    // collecting the sales revenue, and publishing a work offer
    expect(screen.getAllByText("TreasuryAdapter.setCallAllowed")).toHaveLength(2);
    expect(screen.queryByText("WorkOffers.setArbitrator")).not.toBeInTheDocument();
    unmountCommerce();

    renderWithProviders(<DeployStepList steps={configureRunning()} authorityMode="admin_managed" hasWorkOffersArbitrator />);
    expect(screen.getByText("WorkOffers.setArbitrator")).toBeInTheDocument();
  });

  it("offers an optional arbitrator on the authority step and blocks an invalid one", async () => {
    let latest: CommunityDeploymentConfig | undefined;
    render(<Host onValue={(v) => (latest = v)} />, { wrapper: TestWrapper });
    await userEvent.type(screen.getByLabelText(/Community name/i), "Test");
    await userEvent.click(screen.getByRole("button", { name: /Next/i }));
    await userEvent.type(screen.getByLabelText(/^Description$/i), "Desc");
    await userEvent.click(screen.getByRole("button", { name: /Next/i }));
    await userEvent.click(screen.getByRole("button", { name: /Next/i }));
    await userEvent.click(screen.getByRole("radio", { name: /Admin-managed/i }));

    const input = screen.getByLabelText(/Commerce arbitrator/i);
    expect(screen.getByRole("button", { name: /Next/i })).toBeEnabled();
    await userEvent.type(input, "0xnope");
    expect(screen.getByRole("button", { name: /Next/i })).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, ARBITRATOR);
    expect(screen.getByRole("button", { name: /Next/i })).toBeEnabled();
    expect(latest?.commerceArbitrator).toBe(ARBITRATOR);

    // SHI-337: the work offers arbitrator is optional too and blocks an invalid address
    const offers = screen.getByLabelText(/Work offers arbitrator/i);
    await userEvent.type(offers, "0xnope");
    expect(screen.getByRole("button", { name: /Next/i })).toBeDisabled();
    expect(validateDeploymentConfig(latest!).errors.join()).toMatch(/Work offers arbitrator/);
    await userEvent.clear(offers);
    await userEvent.type(offers, ARBITRATOR);
    expect(screen.getByRole("button", { name: /Next/i })).toBeEnabled();
    expect(latest?.workOffersArbitrator).toBe(ARBITRATOR);
    expect(validateDeploymentConfig(latest!).errors.join()).not.toMatch(/Work offers arbitrator/);
  });
});
