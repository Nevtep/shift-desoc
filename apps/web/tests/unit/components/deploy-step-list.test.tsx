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
  it("admin-managed has nothing to sign", () => {
    renderWithProviders(<DeployStepList steps={finalizeRunning("admin_managed")} authorityMode="admin_managed" />);

    expect(screen.queryAllByTestId("planned-tx-purpose")).toHaveLength(0);
    expect(screen.queryByText(/ 1 of /)).not.toBeInTheDocument();
  });

  it("governance-managed signs one transaction", async () => {
    renderWithProviders(<DeployStepList steps={finalizeRunning("governance_managed")} authorityMode="governance_managed" />);

    expect(await screen.findByText("BootstrapCoordinator.finishGovernanceManaged")).toBeInTheDocument();
    expect(screen.getByText(/ 1 of 1/)).toBeInTheDocument();
    expect(screen.getAllByTestId("planned-tx-purpose")).toHaveLength(1);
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
    expect(screen.getByText("Safe.execTransaction")).toBeInTheDocument();
    expect(screen.getByText("BootstrapCoordinator.multicall")).toBeInTheDocument();
    expect(screen.getByText(/ 3 of 3/)).toBeInTheDocument();
    expect(screen.getAllByTestId("planned-tx-purpose")).toHaveLength(3);
    for (const purpose of screen.getAllByTestId("planned-tx-purpose")) expect(purpose.textContent?.length).toBeGreaterThan(10);
  });

  it("lets the long contract.function name break inside its card instead of overflowing on the right", async () => {
    renderWithProviders(<DeployStepList steps={configureRunning(0)} authorityMode="governance_managed" />);

    const name = await screen.findByText("CommunityRegistry.bootstrapCommunity");
    expect(name.className).toMatch(/break-all|break-words/);
    expect(name.parentElement?.className).toMatch(/min-w-0/);
    const purpose = screen.getAllByTestId("planned-tx-purpose")[0];
    expect(purpose.className).toMatch(/break-words/);
  });

  it("never grows the count past the plan, even if more transactions confirm than planned", async () => {
    renderWithProviders(<DeployStepList steps={configureRunning(3)} authorityMode="governance_managed" />);

    expect(await screen.findByText(/3 of 3/i)).toBeInTheDocument();
    expect(screen.queryByText(/ 4 of /)).not.toBeInTheDocument();
    expect(screen.queryByText(/ of 4/)).not.toBeInTheDocument();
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

    expect(await screen.findByText(/ 2 of 3 — failed/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Resume will retry this transaction/i)).toHaveLength(1);
  });
});
