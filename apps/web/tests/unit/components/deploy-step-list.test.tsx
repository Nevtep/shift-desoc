import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DeployStepList } from "../../../components/home/deploy-step-list";
import type { AuthorityMode } from "../../../lib/deploy/types";
import { applyAuthorityModeToSteps, createInitialSteps, transitionStep } from "../../../lib/deploy/wizard-machine";
import { renderWithProviders } from "../utils";

function finalizeRunning(mode: AuthorityMode) {
  let steps = createInitialSteps(mode);
  steps = applyAuthorityModeToSteps(steps, mode);
  for (const key of ["PRECHECKS", "PROVISION_TREASURY_SAFE", "DEPLOY_STACK", "CONFIGURE_ACCESS_PERMISSIONS"] as const) {
    steps = transitionStep(steps, key, "succeeded");
  }
  return transitionStep(steps, "FINALIZE_AUTHORITY_MODE", "running");
}

describe("DeployStepList finalize rows", () => {
  it("admin-managed shows only the bootstrap coordinator revoke row", async () => {
    renderWithProviders(<DeployStepList steps={finalizeRunning("admin_managed")} authorityMode="admin_managed" />);

    expect(await screen.findByText(/Revoke bootstrap coordinator admin role 1 of 2/i)).toBeInTheDocument();
    expect(screen.queryByText(/Grant timelock admin role/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Revoke deployer admin role/i)).not.toBeInTheDocument();
  });

  it("governance-managed keeps grant timelock then revoke deployer rows", async () => {
    renderWithProviders(<DeployStepList steps={finalizeRunning("governance_managed")} authorityMode="governance_managed" />);

    expect(await screen.findByText(/Let the Governor propose on the timelock 1 of 9/i)).toBeInTheDocument();
    expect(screen.getByText(/Renounce the timelock admin role 4 of 9/i)).toBeInTheDocument();
    // SHI-245/SHI-286: the Safe and the registry admin move to the timelock before the AccessManager grant.
    expect(screen.getByText(/Hand the Safe to the timelock 5 of 9/i)).toBeInTheDocument();
    expect(screen.getByText(/Grant timelock admin role 7 of 9/i)).toBeInTheDocument();
    expect(screen.getByText(/Revoke bootstrap coordinator admin role 8 of 9/i)).toBeInTheDocument();
    expect(screen.getByText(/Revoke deployer admin role 9 of 9/i)).toBeInTheDocument();
  });
});

describe("DeployStepList per-transaction explorer links", () => {
  const h = (n: number) => `0x${String(n).repeat(64)}` as `0x${string}`;

  function deployStackWithHashes(hashes: `0x${string}`[], expected: number) {
    const steps = createInitialSteps("admin_managed");
    return steps.map((s) =>
      s.key === "PRECHECKS" || s.key === "PROVISION_TREASURY_SAFE"
        ? { ...s, status: "succeeded" as const }
        : s.key === "DEPLOY_STACK"
          ? {
              ...s,
              status: "running" as const,
              expectedTxCount: expected,
              confirmedTxCount: hashes.length,
              txHashes: hashes
            }
          : s
    );
  }

  it("links each confirmed transaction to its own hash, in order", async () => {
    const steps = deployStackWithHashes([h(1), h(2), h(3)], 5);
    renderWithProviders(<DeployStepList steps={steps} txUrl={(hash) => `https://explorer.test/tx/${hash}`} />);

    const links = await screen.findAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual([h(1), h(2), h(3)].map((x) => `https://explorer.test/tx/${x}`));
  });

  it("keeps earlier links unchanged after a later transaction is added", async () => {
    const txUrl = (hash: string) => `https://explorer.test/tx/${hash}`;
    const { rerender } = renderWithProviders(
      <DeployStepList steps={deployStackWithHashes([h(1), h(2)], 5)} txUrl={txUrl} />
    );
    await screen.findAllByRole("link");
    rerender(<DeployStepList steps={deployStackWithHashes([h(1), h(2), h(3)], 5)} txUrl={txUrl} />);

    const hrefs = screen.getAllByRole("link").map((l) => l.getAttribute("href"));
    expect(hrefs).toEqual([h(1), h(2), h(3)].map(txUrl));
  });

  it("uses the short link text and places the link under the row text, not beside it", async () => {
    const steps = deployStackWithHashes([h(1)], 5);
    renderWithProviders(<DeployStepList steps={steps} txUrl={(hash) => `https://explorer.test/tx/${hash}`} />);

    const link = await screen.findByRole("link", { name: /^(Ver en explorador|View on explorer)$/ });
    const column = link.parentElement as HTMLElement;
    expect(column.children[0]).not.toBe(link);
    expect(column.children[0]).toHaveTextContent(/confirm/i);
    expect(link).toBe(column.lastElementChild);
    const row = column.parentElement as HTMLElement;
    expect(row.contains(link)).toBe(true);
    expect(link.parentElement).not.toBe(row);
  });

  it("renders no link for pending or in-progress transactions", async () => {
    renderWithProviders(
      <DeployStepList steps={deployStackWithHashes([h(1)], 4)} txUrl={(hash) => `https://explorer.test/tx/${hash}`} />
    );
    await screen.findAllByRole("link");
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
});

describe("DeployStepList planned transactions (steps 3 and 4)", () => {
  function configureRunning(confirmed: number) {
    let steps = createInitialSteps("governance_managed");
    for (const key of ["PRECHECKS", "PROVISION_TREASURY_SAFE", "DEPLOY_STACK"] as const) steps = transitionStep(steps, key, "succeeded");
    return transitionStep(steps, "CONFIGURE_ACCESS_PERMISSIONS", "running", { confirmedTxCount: confirmed });
  }

  it("shows the full step 3 plan with contract, function and purpose before the first signature", async () => {
    renderWithProviders(<DeployStepList steps={configureRunning(0)} authorityMode="governance_managed" />);

    expect(await screen.findByText("CommunityRegistry.bootstrapCommunity")).toBeInTheDocument();
    expect(screen.getByText("BootstrapCoordinator.bootstrapAccessAndRuntime")).toBeInTheDocument();
    expect(screen.getByText(/Bootstrap community registry 1 of 21/i)).toBeInTheDocument();
    expect(screen.getByText(/Apply access-role wiring 7 of 21/i)).toBeInTheDocument();
    expect(screen.getByText("BootstrapCoordinator.bootstrapMembership")).toBeInTheDocument();
    // MembershipInvites and WorkOffers
    expect(screen.getAllByText("CommunityRegistry.setExtensionModule")).toHaveLength(2);
    expect(screen.getAllByTestId("planned-tx-purpose")).toHaveLength(21);
    for (const purpose of screen.getAllByTestId("planned-tx-purpose")) expect(purpose.textContent?.length).toBeGreaterThan(10);
  });

  it("lets the long contract.function name break inside its card instead of overflowing on the right", async () => {
    renderWithProviders(<DeployStepList steps={configureRunning(0)} authorityMode="governance_managed" />);

    const name = await screen.findByText("BootstrapCoordinator.bootstrapAccessAndRuntime");
    expect(name.className).toMatch(/break-all|break-words/);
    expect(name.parentElement?.className).toMatch(/min-w-0/);
    const purpose = screen.getAllByTestId("planned-tx-purpose")[0];
    expect(purpose.className).toMatch(/break-words/);
  });

  it("never grows the count past the plan, even if more transactions confirm than planned", async () => {
    renderWithProviders(<DeployStepList steps={configureRunning(21)} authorityMode="governance_managed" />);

    expect(await screen.findByText(/21 of 21/i)).toBeInTheDocument();
    expect(screen.queryByText(/ 23 of /)).not.toBeInTheDocument();
    expect(screen.queryByText(/ of 23/)).not.toBeInTheDocument();
  });

  it("shows contract and function for each step 4 transaction", async () => {
    renderWithProviders(<DeployStepList steps={finalizeRunning("governance_managed")} authorityMode="governance_managed" />);

    expect(await screen.findAllByText("AccessManager.revokeRole")).toHaveLength(2);
    expect(screen.getByText("AccessManager.grantRole")).toBeInTheDocument();
  });

  it("does not add contract rows to the deploy-layer step", async () => {
    let steps = transitionStep(
      transitionStep(createInitialSteps("admin_managed"), "PRECHECKS", "succeeded"),
      "PROVISION_TREASURY_SAFE",
      "succeeded",
    );
    steps = transitionStep(steps, "DEPLOY_STACK", "running");
    renderWithProviders(<DeployStepList steps={steps} authorityMode="admin_managed" />);

    await screen.findAllByText(/Layer deployment/i);
    expect(screen.queryAllByTestId("planned-tx-purpose")).toHaveLength(0);
  });
});

describe("DeployStepList failed sub-transaction (SHI-176)", () => {
  it("marks the transaction that failed and says Resume retries it", async () => {
    let steps = createInitialSteps("admin_managed");
    steps = applyAuthorityModeToSteps(steps, "admin_managed");
    for (const key of ["PRECHECKS", "PROVISION_TREASURY_SAFE", "DEPLOY_STACK"] as const) steps = transitionStep(steps, key, "succeeded");
    steps = transitionStep(steps, "CONFIGURE_ACCESS_PERMISSIONS", "failed", { failureReason: "reverted" });
    steps = steps.map((step) =>
      step.key === "CONFIGURE_ACCESS_PERMISSIONS" ? { ...step, confirmedTxCount: 1 } : step
    );

    renderWithProviders(<DeployStepList steps={steps} authorityMode="admin_managed" />);

    expect(await screen.findByText(/Deploy the treasury policy guard 2 of 21 — failed/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Resume will retry this transaction/i)).toHaveLength(1);
  });
});
