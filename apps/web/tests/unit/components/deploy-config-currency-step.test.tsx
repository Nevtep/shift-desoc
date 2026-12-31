import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DeployConfigSteps } from "../../../components/home/deploy-config-steps";
import { createDefaultDeploymentConfig, validateDeploymentConfig, type CommunityDeploymentConfig } from "../../../lib/deploy/config";
import { mockWagmiHooks, TestWrapper } from "../utils";

const USDC_A = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const USDC_B = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const OTHER = "0x00000000000000000000000000000000000000aa";

const tokenOptions = vi.hoisted(() => ({ current: [] as { label: string; address: string }[] }));
vi.mock("../../../lib/deploy/stable-tokens", () => ({
  getStableTokenOptions: () => tokenOptions.current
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

async function openCurrencyStep() {
  await userEvent.type(screen.getByLabelText(/Community name/i), "Test Community");
  await userEvent.click(screen.getByRole("button", { name: /Next/i }));
  await userEvent.type(screen.getByLabelText(/^Description$/i), "Test Description");
  await userEvent.click(screen.getByRole("button", { name: /Next/i }));
}

describe("Deploy wizard currency step", () => {
  beforeEach(() => {
    mockWagmiHooks({ connected: true, chainId: 84532 });
  });

  it("pre-selects the only currency and shows no validation message", async () => {
    tokenOptions.current = [{ label: "USDC A", address: USDC_A }];
    let latest: CommunityDeploymentConfig | undefined;
    render(<Host onValue={(v) => (latest = v)} />, { wrapper: TestWrapper });
    await openCurrencyStep();

    expect(screen.getByText(/^Selected$/i)).toBeInTheDocument();
    expect(latest?.treasuryStableToken).toBe(USDC_A);
    expect(latest?.supportedTokensCsv).toBe(USDC_A);
    expect(screen.queryByText(/Please select a currency/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Next/i })).toBeEnabled();
  });

  it("pre-selects nothing when there are several currencies", async () => {
    tokenOptions.current = [
      { label: "USDC A", address: USDC_A },
      { label: "USDC B", address: USDC_B }
    ];
    let latest: CommunityDeploymentConfig | undefined;
    render(<Host onValue={(v) => (latest = v)} />, { wrapper: TestWrapper });
    await openCurrencyStep();

    expect(latest?.treasuryStableToken).toBe("");
    expect(screen.queryByText(/^Selected$/i)).not.toBeInTheDocument();
  });

  it("hides the validation message once a currency is picked among several", async () => {
    tokenOptions.current = [
      { label: "USDC A", address: USDC_A },
      { label: "USDC B", address: USDC_B }
    ];
    render(<Host />, { wrapper: TestWrapper });
    await openCurrencyStep();
    expect(screen.getByText(/Please select a currency/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /USDC B/i }));
    expect(screen.queryByText(/Please select a currency/i)).not.toBeInTheDocument();
  });

  it("follows the single option when it changes", async () => {
    tokenOptions.current = [{ label: "USDC A", address: USDC_A }];
    let latest: CommunityDeploymentConfig | undefined;
    const { rerender } = render(<Host onValue={(v) => (latest = v)} />, { wrapper: TestWrapper });
    await openCurrencyStep();
    expect(latest?.treasuryStableToken).toBe(USDC_A);

    tokenOptions.current = [{ label: "Other", address: OTHER }];
    rerender(<Host onValue={(v) => (latest = v)} />);

    expect(latest?.treasuryStableToken).toBe(OTHER);
    expect(latest?.supportedTokensCsv).toBe(OTHER);
  });

  it("shows the investor cap and the work split as percentages, 50% by default (SHI-333)", async () => {
    tokenOptions.current = [{ label: "USDC A", address: USDC_A }];
    let latest: CommunityDeploymentConfig | undefined;
    render(<Host onValue={(v) => (latest = v)} />, { wrapper: TestWrapper });
    await openCurrencyStep();

    const cap = screen.getByLabelText(/Investor share cap/i);
    const work = screen.getByLabelText(/Work share/i);
    expect(cap).toHaveValue("50");
    expect(work).toHaveValue("50");

    await userEvent.clear(cap);
    await userEvent.type(cap, "30");
    await userEvent.clear(work);
    await userEvent.type(work, "62.5");
    expect(latest?.investorShareCapBps).toBe(3000);
    expect(latest?.workShareBps).toBe(6250);
    expect(screen.getByRole("button", { name: /Next/i })).toBeEnabled();
  });

  it("blocks a share above 100%", async () => {
    tokenOptions.current = [{ label: "USDC A", address: USDC_A }];
    render(<Host />, { wrapper: TestWrapper });
    await openCurrencyStep();

    const cap = screen.getByLabelText(/Investor share cap/i);
    await userEvent.clear(cap);
    await userEvent.type(cap, "120");
    expect(screen.getByText(/between 0 and 100/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Next/i })).toBeDisabled();
  });
});
