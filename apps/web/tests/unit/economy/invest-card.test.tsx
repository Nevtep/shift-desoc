import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hook = vi.hoisted(() => ({ value: {} as Record<string, unknown>, approve: vi.fn(), invest: vi.fn() }));
vi.mock("../../../hooks/useInvestments", () => ({
  useInvestCohort: () => ({ ...hook.value, approve: hook.approve, invest: hook.invest }),
  useInvestments: () => ({ items: [], isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("../../../hooks/useCohorts", () => ({
  useCohorts: () => ({ cohorts: [{ cohortId: 2, targetRoiBps: 15000, active: true, completed: false }], isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("wagmi", () => ({ useAccount: () => ({ address: "0x00000000000000000000000000000000000000a1" }) }));

import { InvestCard } from "../../../components/economy/invest-card";
import { getInvestI18n } from "../../../lib/i18n-invest";
import { getWriteSurfaceI18n } from "../../../lib/i18n-write-surface";

const t = getInvestI18n();
const base = { ready: true, readError: false, decimals: 6, balance: 9_000_000n, allowance: 0n, cohort: { active: true, expired: false, staged: false }, paused: false, moduleReady: true, status: { kind: "idle" }, received: null };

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
    render(<InvestCard communityId={1} />);
    const statement = screen.getByTestId("risk-statement");
    for (const line of t.statement) expect(statement.textContent).toContain(line);
    const button = screen.getByRole("button", { name: t.approve });
    expect(statement.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("requires the acknowledgement and an amount, and says what is missing", () => {
    render(<InvestCard communityId={1} />);
    expect(screen.getByRole("button", { name: t.approve })).toBeDisabled();
    expect(screen.getByText(t.blocked.amount)).toBeInTheDocument();
    fill("5");
    expect(screen.getByRole("button", { name: t.approve })).toBeDisabled();
    expect(screen.getByText(t.blocked.acknowledge)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(t.acknowledge));
    expect(screen.getByRole("button", { name: t.approve })).toBeEnabled();
  });

  it("previews the weight and approves the USDC first", () => {
    render(<InvestCard communityId={1} />);
    fill("5");
    fireEvent.click(screen.getByLabelText(t.acknowledge));
    expect(screen.getByTestId("weight-preview").textContent).toContain("5");
    fireEvent.click(screen.getByRole("button", { name: t.approve }));
    expect(hook.approve).toHaveBeenCalledWith(5_000_000n);
  });

  it("is a single invest call when already approved, with the amount in base units", () => {
    hook.value = { ...base, allowance: 9_000_000n };
    render(<InvestCard communityId={1} />);
    fill("5");
    fireEvent.click(screen.getByLabelText(t.acknowledge));
    fireEvent.click(screen.getByRole("button", { name: t.invest }));
    expect(hook.invest).toHaveBeenCalledWith(5_000_000n);
  });

  it("explains why it cannot invest (insufficient USDC, inactive cohort)", () => {
    hook.value = { ...base, balance: 1n };
    const { unmount } = render(<InvestCard communityId={1} />);
    fill("5");
    expect(screen.getByText(t.blocked["insufficient-usdc"])).toBeInTheDocument();
    unmount();
    hook.value = { ...base, cohort: { active: false, expired: false, staged: false } };
    render(<InvestCard communityId={1} />);
    fill("5");
    expect(screen.getByText(t.blocked["cohort-inactive"])).toBeInTheDocument();
  });

  it("shows the weight received after confirmation", () => {
    hook.value = { ...base, status: { kind: "done" }, received: 5_000_000n };
    render(<InvestCard communityId={1} />);
    expect(screen.getByTestId("weight-received").textContent).toContain("5");
  });

  it("says 'waiting for your signature' while the wallet prompt is open", () => {
    hook.value = { ...base, status: { kind: "awaiting_signature" } };
    render(<InvestCard communityId={1} />);
    expect(screen.getByRole("status").textContent).toBe(getWriteSurfaceI18n().awaitingSignature);
  });

  it("shows the simulating text while simulating, and 'submitted' only once sent", () => {
    hook.value = { ...base, status: { kind: "simulating" } };
    const { unmount } = render(<InvestCard communityId={1} />);
    expect(screen.getByRole("status").textContent).toBe(getWriteSurfaceI18n().simulating);
    expect(screen.queryByText(t.submitted)).toBeNull();
    unmount();
    hook.value = { ...base, status: { kind: "sending" } };
    render(<InvestCard communityId={1} />);
    expect(screen.getByRole("status").textContent).toBe(t.submitted);
  });

  it("shows a neutral 'rejected' message, not 'failed', when the user declined the signature", () => {
    hook.value = { ...base, status: { kind: "error", rejected: true } };
    render(<InvestCard communityId={1} />);
    expect(screen.getByRole("alert").textContent).toBe(t.rejected);
    expect(screen.queryByText(t.failed)).toBeNull();
  });

  it("shows an alert when the on-chain reads failed", () => {
    hook.value = { ...base, ready: false, readError: true };
    render(<InvestCard communityId={1} />);
    expect(screen.getByRole("alert").textContent).toContain(t.unavailable);
  });

  it("says in text when the amount has more decimals than USDC supports, and does not enable the button", () => {
    render(<InvestCard communityId={1} />);
    fill("1.0000009");
    fireEvent.click(screen.getByLabelText(t.acknowledge));
    expect(screen.getByRole("alert").textContent).toContain(t.tooManyDecimals(6));
    expect(screen.getByRole("button", { name: t.approve })).toBeDisabled();
  });
});
