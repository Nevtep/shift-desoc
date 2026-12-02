import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DeployStepList } from "../../../components/home/deploy-step-list";
import type { AuthorityMode } from "../../../lib/deploy/types";
import { applyAuthorityModeToSteps, createInitialSteps, transitionStep } from "../../../lib/deploy/wizard-machine";
import { renderWithProviders } from "../utils";

function finalizeRunning(mode: AuthorityMode) {
  let steps = createInitialSteps(mode);
  steps = applyAuthorityModeToSteps(steps, mode);
  for (const key of ["PRECHECKS", "DEPLOY_STACK", "CONFIGURE_ACCESS_PERMISSIONS"] as const) {
    steps = transitionStep(steps, key, "succeeded");
  }
  return transitionStep(steps, "FINALIZE_AUTHORITY_MODE", "running");
}

describe("DeployStepList finalize rows", () => {
  it("admin-managed shows only the bootstrap coordinator revoke row", async () => {
    renderWithProviders(<DeployStepList steps={finalizeRunning("admin_managed")} authorityMode="admin_managed" />);

    expect(await screen.findByText(/Revoke bootstrap coordinator admin role 1 of 1/i)).toBeInTheDocument();
    expect(screen.queryByText(/Grant timelock admin role/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Revoke deployer admin role/i)).not.toBeInTheDocument();
  });

  it("governance-managed keeps grant timelock then revoke deployer rows", async () => {
    renderWithProviders(<DeployStepList steps={finalizeRunning("governance_managed")} authorityMode="governance_managed" />);

    expect(await screen.findByText(/Grant timelock admin role 1 of 2/i)).toBeInTheDocument();
    expect(screen.getByText(/Revoke deployer admin role 2 of 2/i)).toBeInTheDocument();
  });
});

describe("DeployStepList per-transaction explorer links", () => {
  const h = (n: number) => `0x${String(n).repeat(64)}` as `0x${string}`;

  function deployStackWithHashes(hashes: `0x${string}`[], expected: number) {
    const steps = createInitialSteps("admin_managed");
    return steps.map((s) =>
      s.key === "PRECHECKS"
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
