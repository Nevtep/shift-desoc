import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DeployConfigSteps } from "../../../../components/home/deploy-config-steps";
import { createDefaultDeploymentConfig, validateDeploymentConfig } from "../../../../lib/deploy/config";
import { mockWagmiHooks, TestWrapper } from "../../utils";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const WARNING = /This community will have zero voting power\. It can never be handed to governance until a founder receives tokens\./;

vi.mock("../../../../lib/deploy/stable-tokens", () => ({
  getStableTokenOptions: () => [{ label: "USDC", address: USDC }]
}));

function Host() {
  const [value, setValue] = useState(() => createDefaultDeploymentConfig());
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

const next = () => userEvent.click(screen.getByRole("button", { name: /^Next/i }));

async function openFoundersStep() {
  await userEvent.type(screen.getByLabelText(/Community name/i), "Test");
  await next();
  await userEvent.type(screen.getByLabelText(/^Description$/i), "Desc");
  await next();
  await next();
  await userEvent.click(screen.getByRole("radio", { name: /Admin-managed/i }));
  await next();
}

describe("zero voting power warning in the wizard (SHI-327 R-04)", () => {
  beforeEach(() => {
    mockWagmiHooks({ connected: true, chainId: 84532 });
  });

  it("blocks creation until the warning is acknowledged", async () => {
    render(<Host />, { wrapper: TestWrapper });
    await openFoundersStep();
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    await next();

    const create = screen.getByRole("button", { name: /Create community/i });
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    expect(create).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: /zero voting power/i }));
    expect(create).toBeEnabled();
  });

  it("disappears once someone receives tokens", async () => {
    render(<Host />, { wrapper: TestWrapper });
    await openFoundersStep();
    await userEvent.type(screen.getByLabelText(/Initial token amount/i), "100");
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
    await next();
    expect(screen.getByRole("button", { name: /Create community/i })).toBeEnabled();
  });
});
