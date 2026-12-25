import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hook = vi.hoisted(() => ({ value: {} as Record<string, unknown>, approve: vi.fn(), invest: vi.fn() }));
vi.mock("../../../hooks/useInvestments", () => ({
  useInvestRound: () => ({ ...hook.value, approve: hook.approve, invest: hook.invest }),
}));
vi.mock("wagmi", () => ({ useAccount: () => ({ address: "0x00000000000000000000000000000000000000a1" }) }));

import { InvestCard } from "../../../components/economy/invest-card";
import { getInvestI18n } from "../../../lib/i18n-invest";
import { getWriteSurfaceI18n } from "../../../lib/i18n-write-surface";
import { getModuleReadI18n } from "../../../lib/i18n-module-read";

const t = getInvestI18n();
const base = { ready: true, readError: false, decimals: 6, balance: 9_000_000n, allowance: 0n, round: { open: true, remaining: 20_000_000n }, paused: false, moduleReady: true, status: { kind: "idle" } };
const card = () => <InvestCard communityId={1} cohortId={2} recoveryTargetBps={15000} onInvested={vi.fn()} />;

beforeEach(() => {
  hook.approve.mockClear();
  hook.invest.mockClear();
  hook.value = base;
});

const fill = (amount: string) => {
  fireEvent.change(screen.getByLabelText(t.amount), { target: { value: amount } });
};

describe("InvestCard (S5)", () => {
  it("shows the full plain-language risk statement before the invest button", () => {
    render(card());
    const statement = screen.getByTestId("risk-statement");
    for (const line of t.statement) expect(statement.textContent).toContain(line);
    const button = screen.getByRole("button", { name: t.approve });
    expect(statement.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("requires the acknowledgement and an amount, and says what is missing", () => {
    render(card());
    expect(screen.getByRole("button", { name: t.approve })).toBeDisabled();
    expect(screen.getByText(t.blocked.amount)).toBeInTheDocument();
    fill("5");
    expect(screen.getByRole("button", { name: t.approve })).toBeDisabled();
    expect(screen.getByText(t.blocked.acknowledge)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(t.acknowledge));
    expect(screen.getByRole("button", { name: t.approve })).toBeEnabled();
  });

  it("shows the recovery target and what is left, and approves the USDC first", () => {
    render(card());
    expect(screen.getByTestId("invest-card").textContent).toContain("150%");
    expect(screen.getByTestId("invest-card").textContent).toContain("20");
    fill("5");
    fireEvent.click(screen.getByLabelText(t.acknowledge));
    fireEvent.click(screen.getByRole("button", { name: t.approve }));
    expect(hook.approve).toHaveBeenCalledWith(5_000_000n);
  });

  it("is a single invest call when already approved, with the amount in base units", () => {
    hook.value = { ...base, allowance: 9_000_000n };
    render(card());
    fill("5");
    fireEvent.click(screen.getByLabelText(t.acknowledge));
    fireEvent.click(screen.getByRole("button", { name: t.invest }));
    expect(hook.invest).toHaveBeenCalledWith(5_000_000n);
  });

  it("explains why it cannot invest (insufficient USDC, closed round, above the target)", () => {
    hook.value = { ...base, balance: 1n };
    const { unmount } = render(card());
    fill("5");
    expect(screen.getByText(t.blocked["insufficient-usdc"])).toBeInTheDocument();
    unmount();
    hook.value = { ...base, round: { open: false, remaining: 20_000_000n } };
    const second = render(card());
    fill("5");
    expect(screen.getByText(t.blocked["round-closed"])).toBeInTheDocument();
    second.unmount();
    hook.value = { ...base, round: { open: true, remaining: 1_000_000n } };
    render(card());
    fill("5");
    expect(screen.getByText(t.blocked["above-target"])).toBeInTheDocument();
  });

  it("confirms the investment", () => {
    hook.value = { ...base, status: { kind: "done" } };
    render(card());
    expect(screen.getByRole("status").textContent).toBe(t.confirmed);
  });

  it("says 'waiting for your signature' while the wallet prompt is open", () => {
    hook.value = { ...base, status: { kind: "awaiting_signature" } };
    render(card());
    expect(screen.getByRole("status").textContent).toBe(getWriteSurfaceI18n().awaitingSignature);
  });

  it("shows the simulating text while simulating, and 'submitted' only once sent", () => {
    hook.value = { ...base, status: { kind: "simulating" } };
    const { unmount } = render(card());
    expect(screen.getByRole("status").textContent).toBe(getWriteSurfaceI18n().simulating);
    expect(screen.queryByText(t.submitted)).toBeNull();
    unmount();
    hook.value = { ...base, status: { kind: "sending" } };
    render(card());
    expect(screen.getByRole("status").textContent).toBe(t.submitted);
  });

  it("shows a neutral 'rejected' message, not 'failed', when the user declined the signature", () => {
    hook.value = { ...base, status: { kind: "error", rejected: true } };
    render(card());
    expect(screen.getByRole("alert").textContent).toBe(t.rejected);
    expect(screen.queryByText(t.failed)).toBeNull();
  });

  it("shows an alert when the on-chain reads failed", () => {
    hook.value = { ...base, ready: false, readError: true };
    render(card());
    expect(screen.getByRole("alert").textContent).toContain(t.unavailable);
  });

  it("says in text when the amount has more decimals than USDC supports, and does not enable the button", () => {
    render(card());
    fill("1.0000009");
    fireEvent.click(screen.getByLabelText(t.acknowledge));
    expect(screen.getByRole("alert").textContent).toContain(t.tooManyDecimals(6));
    expect(screen.getByRole("button", { name: t.approve })).toBeDisabled();
  });
});

describe("InvestCard when the community modules are unknown (SHI-358)", () => {
  it("a failed read says so with Retry, never that the module is missing", () => {
    const refetch = vi.fn();
    hook.value = { ...base, ready: false, moduleReady: false, modulesRead: { modules: null, isError: true, refetch } };
    render(card());
    expect(screen.queryByText(t.moduleMissing)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: getModuleReadI18n().retry }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("a community without the module keeps today's text", () => {
    hook.value = { ...base, ready: false, moduleReady: false, modulesRead: { modules: {}, isError: false } };
    render(card());
    expect(screen.getByText(t.moduleMissing)).toBeInTheDocument();
  });
});
