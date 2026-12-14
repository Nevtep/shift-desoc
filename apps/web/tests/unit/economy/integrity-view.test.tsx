import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const integrity = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("../../../hooks/useReserveIntegrity", () => ({ useReserveIntegrity: () => integrity.value }));

import { IntegrityView } from "../../../components/economy/integrity-view";
import { getEconomyI18n } from "../../../lib/i18n-economy";

const t = getEconomyI18n().integrity;
const base = { loading: false, decimals: 6, symbol: "CT", refetch: vi.fn(), reserve: 100n, totalSupply: 100n, safeBalance: 40_000_000n, escrow: null, accruals: { state: "ready", treasury: 7_000_000n, positions: 2_000_000n, cohorts: 1_000_000n, unclaimedPositions: null, unclaimedCohorts: null } };

describe("IntegrityView (S8)", () => {
  it("says the reserve covers the supply when reserve == supply (text, not colour only)", () => {
    integrity.value = { ...base };
    render(<IntegrityView communityId={1} />);
    expect(screen.getByTestId("integrity-status").textContent).toContain(t.covered);
    expect(screen.queryByRole("alert", { name: "" })).toBeNull();
  });

  it("raises an alert with the shortfall when the reserve is below the supply", () => {
    integrity.value = { ...base, reserve: 99_000_000n, totalSupply: 100_000_000n };
    render(<IntegrityView communityId={1} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(t.breach);
    expect(alert.textContent).toContain("1");
    expect(screen.queryByText(t.covered)).toBeNull();
  });

  it("never shows green when the chain read failed", () => {
    integrity.value = { ...base, reserve: null };
    render(<IntegrityView communityId={1} />);
    expect(screen.getByTestId("integrity-status").textContent).toContain(t.unavailableStatus);
    expect(screen.queryByText(t.covered)).toBeNull();
  });

  it("shows accruals as unavailable, not zero, when the indexer is down", () => {
    integrity.value = { ...base, accruals: { state: "unavailable" } };
    render(<IntegrityView communityId={1} />);
    expect(screen.getByTestId("accrual-treasury").textContent).toContain(t.unavailable);
    expect(screen.getByTestId("accrual-treasury").textContent).not.toMatch(/\b0\b/);
    expect(screen.getByText(t.indexerDown)).toBeInTheDocument();
  });

  it("formats the figures with the token decimals and marks unreported unclaimed fields unavailable", () => {
    integrity.value = { ...base };
    render(<IntegrityView communityId={1} />);
    expect(screen.getByTestId("accrual-treasury").textContent).toContain("7");
    expect(screen.getByTestId("integrity-safe").textContent).toContain("40");
    expect(screen.getByTestId("accrual-unclaimed-positions").textContent).toContain(t.unavailable);
  });
});
