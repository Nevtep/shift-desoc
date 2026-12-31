import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DeployConfigSteps } from "../../../components/home/deploy-config-steps";
import { createDefaultDeploymentConfig, validateDeploymentConfig, type CommunityDeploymentConfig } from "../../../lib/deploy/config";
import { mockWagmiHooks, TestWrapper } from "../utils";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const F1 = "0x1111111111111111111111111111111111111111";
const F2 = "0x2222222222222222222222222222222222222222";

vi.mock("../../../lib/deploy/stable-tokens", () => ({
  getStableTokenOptions: () => [{ label: "USDC", address: USDC }]
}));

function Host({ onValue }: { onValue?: (v: CommunityDeploymentConfig) => void }) {
  const [value, setValue] = useState(() => createDefaultDeploymentConfig());
  onValue?.(value);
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

async function openFoundersStep(mode: RegExp) {
  await userEvent.type(screen.getByLabelText(/Community name/i), "Test Community");
  await userEvent.click(screen.getByRole("button", { name: /Next/i }));
  await userEvent.type(screen.getByLabelText(/^Description$/i), "Test Description");
  await userEvent.click(screen.getByRole("button", { name: /Next/i }));
  await userEvent.click(screen.getByRole("button", { name: /Next/i }));
  await userEvent.click(screen.getByRole("radio", { name: mode }));
  await userEvent.click(screen.getByRole("button", { name: /Next/i }));
}

describe("Deploy wizard founders step (SHI-231)", () => {
  beforeEach(() => {
    mockWagmiHooks({ connected: true, chainId: 84532 });
  });

  it("blocks governance-managed without a founder and a positive amount, with a clear message", async () => {
    render(<Host />, { wrapper: TestWrapper });
    await openFoundersStep(/Governance-managed/i);

    expect(screen.getByText(/at least one founder wallet and an initial amount greater than zero/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Next/i })).toBeDisabled();

    await userEvent.type(screen.getByLabelText(/Initial token amount/i), "0");
    await userEvent.type(screen.getByLabelText(/Founder wallets/i), F1);
    expect(screen.getByRole("button", { name: /Next/i })).toBeDisabled();
  });

  it("enables Next once the amount is positive and founders are valid, storing them in the config", async () => {
    let latest: CommunityDeploymentConfig | undefined;
    render(<Host onValue={(v) => (latest = v)} />, { wrapper: TestWrapper });
    await openFoundersStep(/Governance-managed/i);

    await userEvent.type(screen.getByLabelText(/Founder wallets/i), `${F1}, ${F2}`);
    await userEvent.type(screen.getByLabelText(/Initial token amount/i), "100");

    expect(latest?.founderWalletsCsv).toBe(`${F1}, ${F2}`);
    expect(latest?.initialTokenAmount).toBe("100");
    expect(screen.getByRole("button", { name: /Next/i })).toBeEnabled();
  });

  it("rejects a malformed founder address", async () => {
    render(<Host />, { wrapper: TestWrapper });
    await openFoundersStep(/Governance-managed/i);
    await userEvent.type(screen.getByLabelText(/Founder wallets/i), "0xnope");
    await userEvent.type(screen.getByLabelText(/Initial token amount/i), "10");

    expect(screen.getByText(/valid 0x addresses/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Next/i })).toBeDisabled();
  });

  it("keeps the step optional for admin-managed communities", async () => {
    render(<Host />, { wrapper: TestWrapper });
    await openFoundersStep(/Admin-managed/i);

    expect(screen.getByRole("button", { name: /Next/i })).toBeEnabled();
  });
});
