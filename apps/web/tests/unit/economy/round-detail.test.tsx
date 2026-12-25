import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatEther } from "viem";

const ME = "0x00000000000000000000000000000000000000a1";

const state = vi.hoisted(() => ({
  detail: null as unknown,
  cost: 3n as bigint | undefined,
  /** `ARBITRATION_TIMEOUT` by manager; undefined while it is not read. */
  timeouts: {} as Record<string, bigint | undefined>,
  buttons: [] as Array<{ functionName: string; target?: string; args: readonly unknown[]; value?: bigint; label: string; disabled?: boolean }>,
  forms: [] as Array<{ functionName: string; target?: string; buildArgs: (v: Record<string, unknown>) => unknown[] }>,
  reads: [] as Array<{ address?: string; functionName: string }>,
  decimalsManager: [] as Array<string | undefined>,
}));

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ address: "0x00000000000000000000000000000000000000A1" }),
  useReadContract: (q: { address?: string; functionName: string }) => (state.reads.push(q), { data: q.functionName === "ARBITRATION_TIMEOUT" ? state.timeouts[q.address ?? ""] : state.cost }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: { investmentCohortManager: "0x1", accessManager: "0x2" } }) }));
vi.mock("../../../hooks/useCohorts", () => ({ useCohortDetail: () => ({ detail: state.detail, isLoading: false, isError: false, refetch: vi.fn() }) }));
vi.mock("../../../hooks/useInvestments", () => ({
  useInvestmentTokenDecimals: (_: number, manager?: string) => (state.decimalsManager.push(manager), 0),
}));
vi.mock("../../../components/economy/invest-card", () => ({ InvestCard: () => <div data-testid="invest-card" /> }));
vi.mock("../../../components/admin/direct-action-button", () => ({
  DirectActionButton: (props: (typeof state.buttons)[number]) => {
    state.buttons.push(props);
    return <button disabled={props.disabled}>{props.label}</button>;
  },
}));
vi.mock("../../../components/admin/module-call-form", () => ({
  ModuleCallForm: (props: (typeof state.forms)[number]) => {
    state.forms.push(props);
    return <div data-testid={`form-${props.functionName}`} />;
  },
}));

import { RoundDetail } from "../../../components/economy/round-detail";
import { getEconomyI18n } from "../../../lib/i18n-economy";

const t = getEconomyI18n().cohorts;

const cohort = (over: Record<string, unknown> = {}) => ({
  id: "1:2", communityId: 1, cohortId: 2, projectId: "0", manager: "0x1", shareBps: 1000, targetRoiBps: 15000, targetAmount: "1000",
  minAmount: "400", termsHash: "0xt", status: "OPEN", raised: "500", released: "0", recovered: "0", releasesStopped: false,
  reservedBps: 1000, collectingBps: 0, investors: 1, owedTotal: "0", roiProgressBps: 0, createdAt: "", updatedAt: "", ...over,
});
const round = (over: Record<string, unknown> = {}) => ({
  id: "1:2", communityId: 1, cohortId: 2, manager: "0x1", termsHash: "0xt", documentHash: "0xd", deadline: "2000000000", objectionWindow: "604800",
  tranches: 2, trancheBps: [5000, 5000], arbitrator: "0xa", releasedTranches: 0, releasedTotal: "0", withdrawnTotal: "0", refundOpen: false, treasury: null, ...over,
});
const milestone = (over: Record<string, unknown> = {}) => ({
  id: "1:2:1", communityId: 1, cohortId: 2, tranche: 1, milestoneHash: "0xh", dueDate: "2100000000", status: "NONE", evidenceHash: null, windowEnd: null,
  objectedWeight: "0", objectors: 0, objectedAt: null, disputedAt: null, disputeId: null, ruling: null, releasedAmount: null, objections: [], ...over,
});
const me = (over: Record<string, unknown> = {}) => ({ id: "x", investor: ME, invested: "100", tokenIds: ["7"], withdrawn: null, withdrawnAt: null, ...over });
const setDetail = (over: { cohort?: Record<string, unknown>; round?: Record<string, unknown>; milestones?: object[]; investors?: object[] } = {}) => {
  state.detail = { cohort: cohort(over.cohort), round: round(over.round), milestones: over.milestones ?? [milestone()], investors: over.investors ?? [me()], investments: [] };
};
const button = (functionName: string) => state.buttons.find((b) => b.functionName === functionName);

beforeEach(() => {
  state.buttons = [];
  state.forms = [];
  state.reads = [];
  state.decimalsManager = [];
  state.cost = 3n;
  state.timeouts = {};
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(1_900_000_000 * 1000));
  setDetail();
});
afterEach(() => vi.useRealTimers());

describe("RoundDetail (SHI-333)", () => {
  it("shows the terms, progress toward target and minimum, the deadline and the status", () => {
    render(<RoundDetail communityId={1} cohortId={2} />);
    const terms = screen.getByTestId("round-terms").textContent!;
    expect(terms).toContain("10%");
    expect(terms).toContain("150%");
    expect(terms).toContain("500 / 1000");
    expect(terms).toContain("400");
    expect(terms).toContain(t.minimumReached);
    expect(terms).toContain(t.statuses.OPEN);
    expect(terms).toContain(new Date(2_000_000_000 * 1000).toISOString().slice(0, 10));
  });

  it("lets anyone invest while open, and close the round only once the target is reached or the deadline passed", () => {
    const { unmount } = render(<RoundDetail communityId={1} cohortId={2} />);
    expect(screen.getByTestId("invest-card")).toBeInTheDocument();
    expect(button("closeRound")).toBeUndefined();
    unmount();
    state.buttons = [];
    setDetail({ cohort: { raised: "1000" } });
    render(<RoundDetail communityId={1} cohortId={2} />);
    expect(button("closeRound")).toMatchObject({ args: [2n] });
  });

  it("shows the amount an investor can withdraw from a failed round, or after a refund opened", () => {
    setDetail({ cohort: { status: "FAILED" } });
    const { unmount } = render(<RoundDetail communityId={1} cohortId={2} />);
    expect(screen.getByTestId("withdraw").textContent).toContain("100");
    expect(button("withdraw")).toMatchObject({ args: [2n] });
    unmount();
    state.buttons = [];
    setDetail({ cohort: { status: "COLLECTING", raised: "1000" }, round: { refundOpen: true, releasedTotal: "500", releasedTranches: 1 } });
    render(<RoundDetail communityId={1} cohortId={2} />);
    expect(screen.getByTestId("withdraw").textContent).toContain("50");
  });

  it("lists milestones with due date and status; the admin submits the pending one", () => {
    setDetail({ cohort: { status: "COLLECTING", raised: "1000" }, round: { releasedTranches: 1, releasedTotal: "500" } });
    render(<RoundDetail communityId={1} cohortId={2} />);
    const row = screen.getByTestId("milestone-1");
    expect(row.textContent).toContain(t.milestoneStatuses.NONE);
    expect(row.textContent).toContain(new Date(2_100_000_000 * 1000).toISOString().slice(0, 10));
    const submit = state.forms.find((f) => f.functionName === "submitMilestone")!;
    expect(submit.buildArgs({ evidence: `0x${"ab".repeat(32)}` })).toEqual([2n, `0x${"ab".repeat(32)}`]);
  });

  it("an investor objects within the window and sees their weight and the majority", () => {
    setDetail({
      cohort: { status: "COLLECTING", raised: "1000" },
      round: { releasedTranches: 1, releasedTotal: "500" },
      milestones: [milestone({ status: "SUBMITTED", windowEnd: "1900000100", objectedWeight: "100", objectors: 1 })],
    });
    render(<RoundDetail communityId={1} cohortId={2} />);
    expect(button("objectMilestone")).toMatchObject({ args: [2n] });
    const panel = screen.getByTestId("objection").textContent!;
    expect(panel).toContain(`${t.yourWeight}: 100`);
    expect(panel).toContain(`${t.majority} 500`);
  });

  it("takes an objected milestone to the jury paying the arbitration cost, and anyone settles it after its time", () => {
    setDetail({
      cohort: { status: "COLLECTING", raised: "1000" },
      round: { releasedTranches: 1, releasedTotal: "500" },
      milestones: [milestone({ status: "OBJECTED", objectedAt: "1899999000", objectedWeight: "600" })],
    });
    const { unmount } = render(<RoundDetail communityId={1} cohortId={2} />);
    expect(button("requestArbitration")).toMatchObject({ args: [2n], value: 3n });
    expect(screen.getByText(`${t.arbitrationCost}: ${formatEther(3n)} ETH`)).toBeInTheDocument();
    expect(button("finalizeMilestone")).toBeUndefined();
    unmount();
    state.buttons = [];
    setDetail({
      cohort: { status: "COLLECTING", raised: "1000" },
      round: { releasedTranches: 1, releasedTotal: "500" },
      milestones: [milestone({ status: "SUBMITTED", windowEnd: "1800000000" })],
    });
    render(<RoundDetail communityId={1} cohortId={2} />);
    expect(button("finalizeMilestone")).toMatchObject({ args: [2n] });
  });

  it("talks to the manager that created the round, not the community's current one", () => {
    const OLD = "0x0000000000000000000000000000000000000009";
    setDetail({
      cohort: { status: "COLLECTING", raised: "1000", manager: OLD },
      round: { manager: OLD, releasedTranches: 1, releasedTotal: "500" },
      milestones: [milestone({ status: "OBJECTED", objectedAt: "1899999000", objectedWeight: "600" })],
    });
    render(<RoundDetail communityId={1} cohortId={2} />);
    expect(button("requestArbitration")).toMatchObject({ target: OLD });
    expect(state.reads.slice(-2)).toMatchObject([
      { address: OLD, functionName: "arbitrationCost" },
      { address: OLD, functionName: "ARBITRATION_TIMEOUT" },
    ]);
    expect(state.decimalsManager.at(-1)).toBe(OLD);
    state.buttons = [];
    setDetail({ cohort: { status: "COLLECTING", raised: "1000", manager: OLD }, round: { manager: OLD, releasedTranches: 1, releasedTotal: "500" } });
    render(<RoundDetail communityId={1} cohortId={2} />);
    expect(state.forms.at(-1)).toMatchObject({ functionName: "submitMilestone", target: OLD });
  });

  it("SHI-337: after a replacement, a disputed milestone ends with the limit of the round's own manager", () => {
    state.timeouts = { "0x1": BigInt(90 * 86_400), "0x9": BigInt(30 * 86_400) };
    const disputedFor31Days = (manager: string) => {
      state.buttons = [];
      setDetail({
        cohort: { status: "COLLECTING", raised: "1000" },
        round: { manager, releasedTranches: 1, releasedTotal: "500" },
        milestones: [milestone({ status: "DISPUTED", disputedAt: String(1_900_000_000 - 31 * 86_400) })],
      });
      render(<RoundDetail communityId={1} cohortId={2} />).unmount();
      return button("finalizeMilestone");
    };
    expect(disputedFor31Days("0x9")).toMatchObject({ target: "0x9", args: [2n] });
    expect(disputedFor31Days("0x1")).toBeUndefined();
    state.timeouts = {};
    expect(disputedFor31Days("0x9")).toBeUndefined();
  });
});
