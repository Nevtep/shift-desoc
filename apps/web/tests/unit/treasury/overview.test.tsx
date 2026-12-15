import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { getAddress, zeroAddress } from "viem";

import { TreasuryOverviewView, type TreasuryOverviewViewProps } from "../../../components/treasury/treasury-overview";
import { mergeActivityPages } from "../../../lib/treasury/activity-pages";
import type { CustodyFacts } from "../../../lib/treasury/custody";
import type { TreasurySummary } from "../../../lib/economy/treasury";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const GUARD = getAddress("0x00000000000000000000000000000000000000a3");
const TIMELOCK = getAddress("0x00000000000000000000000000000000000000a4");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");
const OTHER = getAddress("0x00000000000000000000000000000000000000b1");
const NOW = 10_000;

const facts = (over: Partial<CustodyFacts> = {}): CustodyFacts => ({
  safe: SAFE,
  owners: [TIMELOCK],
  threshold: 1,
  txGuard: GUARD,
  moduleGuard: GUARD,
  policyGuard: GUARD,
  timelock: TIMELOCK,
  modules: [],
  paused: false,
  pausedUntil: 0,
  repauseAvailableAt: 0,
  ...over,
});

const summary = (over: Partial<TreasurySummary> = {}): TreasurySummary => ({
  communityId: 4,
  safe: SAFE,
  guard: GUARD,
  moduleGuard: GUARD,
  policyGuard: GUARD,
  timelock: TIMELOCK,
  owners: [TIMELOCK],
  threshold: 1,
  guardInstalled: true,
  paused: false,
  pausedUntil: null,
  limits: "off",
  ...over,
});

function view(over: Partial<TreasuryOverviewViewProps> = {}, locale: "en" | "es" = "en") {
  const props: TreasuryOverviewViewProps = {
    locale,
    chainId: 84532,
    now: NOW,
    safe: SAFE,
    communityToken: null,
    summary: { data: summary(), loading: false, failed: false },
    balances: { data: [{ token: USDC, symbol: "USDC", decimals: 6, balance: 1_500_000n }], loading: false, failed: false },
    custody: { data: facts(), loading: false, failed: false },
    activity: { items: [], loading: false, failed: false, onLoadMore: null },
    ...over,
  };
  return render(<TreasuryOverviewView {...props} />);
}

describe("TreasuryOverviewView", () => {
  it("healthy: shows custody read on chain, balances, limits-off and empty activity, with no warnings", () => {
    view();
    expect(screen.getByRole("heading", { name: "Custody" })).toBeTruthy();
    expect(screen.getByTestId("custody-owners").textContent).toContain("governance timelock");
    expect(screen.getByTestId("custody-threshold").textContent).toBe("1");
    expect(screen.queryByTestId("custody-alerts")).toBeNull();
    expect(screen.getByText("1.5")).toBeTruthy();
    expect(screen.getByText("USDC")).toBeTruthy();
    expect(screen.getByText("No spend limit configured (default)")).toBeTruthy();
    expect(screen.getByText("No activity yet.")).toBeTruthy();
  });

  it("limits off is a first-class state, not an empty progress bar", () => {
    view();
    expect(screen.getByTestId("limits-off")).toBeTruthy();
    expect(document.querySelector("progress")).toBeNull();
  });

  it("limits active: shows the window progress, remaining and reset", () => {
    view({
      summary: {
        data: summary({ limits: [{ token: USDC, capBps: null, windowActive: true, windowSpent: 300_000n, windowCap: 1_000_000n }] }),
        loading: false,
        failed: false,
      },
    });
    const progress = document.querySelector("progress") as HTMLProgressElement;
    expect(progress.value).toBe(30);
    expect(progress.getAttribute("aria-label")).toBe("USDC window usage: 30%");
    expect(screen.queryByText("No spend limit configured (default)")).toBeNull();
    expect(screen.getByText(/Remaining: 0\.7/)).toBeTruthy();
  });

  it("a token with a null window cap shows no limit for that token", () => {
    view({ summary: { data: summary({ limits: [{ token: USDC, capBps: null, windowActive: false, windowSpent: null, windowCap: null }] }), loading: false, failed: false } });
    expect(within(screen.getByTestId(`limit-${USDC}`)).getByText(/no limit/)).toBeTruthy();
  });

  it("a per-tx cap alone is shown as the per-transaction cap, not as no limit", () => {
    view({ summary: { data: summary({ limits: [{ token: USDC, capBps: 500, windowActive: false, windowSpent: null, windowCap: null }] }), loading: false, failed: false } });
    const row = within(screen.getByTestId(`limit-${USDC}`));
    expect(row.getByText(/Per-transaction cap: 5%/)).toBeTruthy();
    expect(row.queryByText(/no limit/)).toBeNull();
  });

  it("windowActive=false means the window is off even with historical usage; the per-tx cap still shows", () => {
    view({ summary: { data: summary({ limits: [{ token: USDC, capBps: 500, windowActive: false, windowSpent: 300_000n, windowCap: 1_000_000n }] }), loading: false, failed: false } });
    expect(document.querySelector("progress")).toBeNull();
    expect(within(screen.getByTestId(`limit-${USDC}`)).getByText(/Per-transaction cap: 5%/)).toBeTruthy();
  });

  it("a per-tx cap is rendered next to an active window", () => {
    view({ summary: { data: summary({ limits: [{ token: USDC, capBps: 1000, windowActive: true, windowSpent: 300_000n, windowCap: 1_000_000n }] }), loading: false, failed: false } });
    const row = within(screen.getByTestId(`limit-${USDC}`));
    expect(row.getByText(/Per-transaction cap: 10%/)).toBeTruthy();
    expect(document.querySelector("progress")).not.toBeNull();
  });

  it("an active window with no recorded spend says the window starts with the next spend, never zero spent", () => {
    view({ summary: { data: summary({ limits: [{ token: USDC, capBps: null, windowActive: true, windowSpent: null, windowCap: null }] }), loading: false, failed: false } });
    const row = within(screen.getByTestId(`limit-${USDC}`));
    expect(row.getByText(/starts with the next spend/)).toBeTruthy();
    expect(document.querySelector("progress")).toBeNull();
  });

  it("paused: banner with pausedUntil and countdown, plus the paused custody alert", () => {
    view({ custody: { data: facts({ paused: true, pausedUntil: NOW + 600 }), loading: false, failed: false }, summary: { data: summary({ paused: true, pausedUntil: NOW + 600 }), loading: false, failed: false } });
    expect(screen.getByTestId("paused-banner").textContent).toMatch(/Treasury paused until/);
    expect(screen.getByTestId("paused-banner").textContent).toMatch(/10m 00s left/);
    expect(screen.getByTestId("custody-alerts").textContent).toMatch(/treasury is paused/);
  });

  it("warns when the tx guard slot differs from the policy guard", () => {
    view({ custody: { data: facts({ txGuard: OTHER }), loading: false, failed: false } });
    expect(screen.getByTestId("custody-alerts").textContent).toMatch(/transaction guard is not the adapter's policy guard/);
  });

  it("warns when the module guard slot is empty", () => {
    view({ custody: { data: facts({ moduleGuard: zeroAddress }), loading: false, failed: false } });
    expect(screen.getByTestId("custody-alerts").textContent).toMatch(/module guard is not the adapter's policy guard/);
    expect(screen.getByTestId("custody-module-guard").textContent).toBe("not installed");
  });

  it("warns when modules are enabled", () => {
    view({ custody: { data: facts({ modules: [OTHER] }), loading: false, failed: false } });
    expect(screen.getByTestId("custody-alerts").textContent).toMatch(/modules enabled/);
    expect(screen.getByTestId("custody-modules").textContent).toContain(OTHER);
  });

  it("not governed: admin-managed communities show 'Treasury not yet governed'", () => {
    view({ custody: { data: facts({ owners: [OTHER] }), loading: false, failed: false } });
    expect(screen.getByTestId("custody-alerts").textContent).toMatch(/Treasury not yet governed/);
  });

  it("indexer down: balances still come from the chain; only activity says unavailable", () => {
    view({
      summary: { data: null, loading: false, failed: true },
      activity: { items: null, loading: false, failed: true, onLoadMore: null },
    });
    expect(screen.getByText("1.5")).toBeTruthy();
    expect(screen.getAllByText(/indexer is not responding/).length).toBe(1);
    expect(screen.getByTestId("custody-threshold").textContent).toBe("1");
  });

  it("a failed balance read says so instead of showing zero", () => {
    view({ balances: { data: [{ token: USDC, symbol: "USDC", decimals: 6, balance: null }], loading: false, failed: false } });
    expect(screen.getByRole("row", { name: /USDC Unknown/ })).toBeTruthy();
  });

  it("the whole balance read failing is reported", () => {
    view({ balances: { data: null, loading: false, failed: true } });
    expect(screen.getByText(/Balances could not be read on chain/)).toBeTruthy();
  });

  it("custody read failure is reported instead of shown as healthy", () => {
    view({ custody: { data: null, loading: false, failed: true } });
    expect(screen.getAllByRole("alert").some((n) => /Not all custody data could be read/.test(n.textContent ?? ""))).toBe(true);
    expect(screen.getByTestId("custody-threshold").textContent).toBe("Unknown");
  });

  it("no Safe provisioned yet", () => {
    view({ safe: null, summary: { data: summary({ safe: null }), loading: false, failed: false } });
    expect(screen.getByText("This community does not have a treasury Safe yet.")).toBeTruthy();
  });

  it("loading states", () => {
    view({ balances: { data: null, loading: true, failed: false }, summary: { data: null, loading: true, failed: false }, activity: { items: null, loading: true, failed: false, onLoadMore: null }, custody: { data: null, loading: true, failed: false } });
    expect(screen.getAllByText("Loading…").length).toBeGreaterThanOrEqual(3);
  });

  it("renders the activity list with kinds, amounts, ETA countdowns and tx links", () => {
    view({
      activity: {
        items: [
          { id: "1", kind: "inflow", at: 9000, token: USDC, amount: 10n, counterparty: OTHER, txHash: "0xabc", status: null, eta: null, label: null },
          { id: "2", kind: "adminOp", at: 9100, token: null, amount: null, counterparty: null, txHash: null, status: "announced", eta: NOW + 90, label: null },
        ],
        loading: false,
        failed: false,
        onLoadMore: null,
      },
    });
    expect(within(screen.getByTestId("activity-1")).getByText("Inflow")).toBeTruthy();
    expect(within(screen.getByTestId("activity-1")).getByRole("link").getAttribute("href")).toContain("sepolia.basescan.org/tx/0xabc");
    expect(screen.getByTestId("activity-2").textContent).toMatch(/1m 30s left/);
  });

  it("renders in Spanish with the same states", () => {
    view({}, "es");
    expect(screen.getByRole("heading", { name: "Custodia" })).toBeTruthy();
    expect(screen.getByText("Ningún límite de gasto configurado (por defecto)")).toBeTruthy();
    expect(screen.getByText("Sin actividad todavía.")).toBeTruthy();
  });

  it("never uses the retired 'Safe-ready transaction' or 'not a wallet' copy", () => {
    const { container } = view();
    expect(container.textContent).not.toMatch(/Safe-ready|not a wallet|no es una billetera|listas para la Safe/i);
  });

  it("formats activity amounts with the token decimals known from the balances (raw units only when unknown)", () => {
    view({
      activity: {
        items: [
          { id: "spend:1", kind: "spend", at: null, token: USDC, amount: 1_500_000n, counterparty: null, txHash: null, status: null, eta: null, label: null },
          { id: "spend:2", kind: "spend", at: null, token: OTHER, amount: 42n, counterparty: null, txHash: null, status: null, eta: null, label: null },
        ],
        loading: false,
        failed: false,
        onLoadMore: null,
      },
    });
    expect(screen.getByTestId("activity-spend:1").textContent).toContain("1.5 USDC");
    expect(screen.getByTestId("activity-spend:2").textContent).toContain("42");
  });
});

describe("mergeActivityPages", () => {
  const item = (id: string) => ({ id, kind: "spend" as const, at: null, token: null, amount: null, counterparty: null, txHash: null, status: null, eta: null, label: null });
  it("accumulates pages in offset order and dedupes by id", () => {
    const out = mergeActivityPages({ 20: [item("b"), item("c")], 0: [item("a"), item("b")] });
    expect(out?.map((i) => i.id)).toEqual(["a", "b", "c"]);
  });
  it("is null before any page loaded", () => {
    expect(mergeActivityPages({})).toBeNull();
  });
});
