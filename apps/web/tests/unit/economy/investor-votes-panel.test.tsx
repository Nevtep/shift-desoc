import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const APPROVAL = "0x00000000000000000000000000000000000000ap".replace("ap", "a7");
const NEW_ROUTER = "0x00000000000000000000000000000000000000b2";
const EURC = "0x00000000000000000000000000000000000000e1";

const state = vi.hoisted(() => ({
  approvals: null as unknown,
  approvalArgs: [] as unknown[],
  currencies: null as unknown,
  mine: [] as unknown[],
  approvalAddress: null as string | null,
  buttons: [] as Array<{ functionName: string; args: readonly unknown[]; label: string; target: string }>,
}));

vi.mock("wagmi", () => ({ useAccount: () => ({ address: "0x00000000000000000000000000000000000000a1" }) }));
vi.mock("../../../hooks/useInvestments", () => ({
  useInvestments: () => ({ items: state.mine, isLoading: false, isError: false, refetch: vi.fn() }),
  useInvestmentTokenDecimals: () => 0,
}));
vi.mock("../../../hooks/useCohorts", () => ({
  useCohorts: () => ({ cohorts: [{ cohortId: 1, owedTotal: "100" }, { cohortId: 2, owedTotal: "0" }, { cohortId: 3, owedTotal: "50" }], config: null, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("../../../hooks/useInvestorApprovals", () => ({
  useInvestorApprovals: (...args: unknown[]) => {
    state.approvalArgs = args;
    return { data: state.approvals, isLoading: false, isError: false, refetch: vi.fn() };
  },
  useInvestorApprovalAddress: () => state.approvalAddress,
}));
vi.mock("../../../hooks/useStore", () => ({ useMarketplaceCurrencies: () => ({ data: state.currencies, refetch: vi.fn() }) }));
vi.mock("../../../components/admin/direct-action-button", () => ({
  DirectActionButton: (props: (typeof state.buttons)[number]) => {
    state.buttons.push(props);
    return <button>{props.label}</button>;
  },
}));

import { InvestorVotesPanel } from "../../../components/economy/investor-votes-panel";
import { getEconomyI18n } from "../../../lib/i18n-economy";

const t = getEconomyI18n().investments;
const inv = (cohortId: number, amount: string) => ({ id: `1:${cohortId}`, communityId: 1, cohortId, tokenId: "1", investor: "0x00000000000000000000000000000000000000a1", amount, txHash: "0x", blockNumber: "1", issuedAt: "", endedAt: null });

beforeEach(() => {
  state.approvals = null;
  state.currencies = null;
  state.mine = [inv(1, "40"), inv(2, "10")];
  state.approvalAddress = APPROVAL;
  state.buttons = [];
});

describe("InvestorVotesPanel (SHI-333 S21, SHI-331 S8)", () => {
  it("looks up the approval of an exact replacement address and lets the investor approve with each owed round they hold", () => {
    state.approvals = {
      communityId: 1, kind: 1, target: NEW_ROUTER, approved: false,
      items: [
        { cohortId: 1, raised: "100", owedTotal: "100", weight: "40", approvers: 1, majority: false },
        { cohortId: 3, raised: "50", owedTotal: "50", weight: "50", approvers: 1, majority: true },
      ],
    };
    render(<InvestorVotesPanel communityId={1} />);
    fireEvent.change(screen.getByLabelText(t.targetAddress), { target: { value: NEW_ROUTER } });
    expect(state.approvalArgs).toEqual([1, 1, NEW_ROUTER]);
    expect(screen.getByText(t.notApproved)).toBeInTheDocument();
    expect(screen.getByTestId("approval-1").textContent).toContain(t.no);
    expect(screen.getByTestId("approval-3").textContent).toContain(t.yes);
    const approve = [...new Map(state.buttons.filter((b) => b.functionName === "approve").map((b) => [b.label, b])).values()];
    expect(approve.map((b) => b.args)).toEqual([[1n, 1, NEW_ROUTER]]);
    expect(approve[0].target).toBe(APPROVAL);
  });

  it("switches to the cohort manager (kind 2)", () => {
    render(<InvestorVotesPanel communityId={1} />);
    fireEvent.change(screen.getByLabelText(t.kind), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText(t.targetAddress), { target: { value: NEW_ROUTER } });
    expect(state.approvalArgs).toEqual([1, 2, NEW_ROUTER]);
  });

  it("lets an investor of an owed round object to a pending currency while its window is open", () => {
    state.currencies = {
      communityId: 1, investmentCurrency: "0xusdc", accepted: ["0xusdc"],
      currencies: [{ id: "x", communityId: 1, currency: EURC, status: "pending", objectionKey: "0xkey", objectionEndsAt: String(Math.floor(Date.now() / 1000) + 3600), updatedAt: "", blocked: false }],
    };
    render(<InvestorVotesPanel communityId={1} />);
    const object = [...new Map(state.buttons.filter((b) => b.functionName === "object").map((b) => [b.label, b])).values()];
    expect(object.map((b) => b.args)).toEqual([[1n, "0xkey"]]);
  });

  it("says so when the investor holds no owed round, and when the approval contract is missing", () => {
    state.mine = [inv(2, "10")];
    state.currencies = { communityId: 1, investmentCurrency: null, accepted: [], currencies: [] };
    const { unmount } = render(<InvestorVotesPanel communityId={1} />);
    expect(screen.getByText(t.notInvestor)).toBeInTheDocument();
    unmount();
    state.approvalAddress = null;
    render(<InvestorVotesPanel communityId={1} />);
    expect(screen.getByText(t.unavailable)).toBeInTheDocument();
  });
});
