import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  cohorts: [] as unknown[],
  config: null as unknown,
  forms: [] as Array<{ functionName: string; fields: Array<{ name: string; options?: unknown[] }>; buildArgs: (v: Record<string, unknown>) => unknown[] }>,
}));

vi.mock("wagmi", () => ({ useChainId: () => 84532 }));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: { investmentCohortManager: "0x1", accessManager: "0x2" } }) }));
vi.mock("../../../hooks/useCohorts", () => ({
  useCohorts: () => ({ cohorts: state.cohorts, config: state.config, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("../../../hooks/useInvestments", () => ({ useInvestmentTokenDecimals: () => 6 }));
vi.mock("../../../hooks/useProjects", () => ({ useProjects: () => ({ data: { projects: [{ projectId: "4", cid: "ipfs://hens" }] } }) }));
vi.mock("../../../components/admin/module-call-form", () => ({
  ModuleCallForm: (props: (typeof state.forms)[number]) => {
    state.forms.push(props);
    return <div data-testid={`form-${props.functionName}`} />;
  },
}));

import { CohortsPanel } from "../../../components/economy/cohorts-panel";
import { getEconomyI18n } from "../../../lib/i18n-economy";

const t = getEconomyI18n().cohorts;
const cohort = {
  id: "1:2", communityId: 1, cohortId: 2, projectId: "4", manager: "0x1", shareBps: 1000, targetRoiBps: 15000, targetAmount: "1000000000",
  minAmount: "400000000", termsHash: "0xt", status: "OPEN", raised: "500000000", released: "0", recovered: "0", releasesStopped: false,
  reservedBps: 1000, collectingBps: 0, investors: 2, owedTotal: "0", roiProgressBps: 0, createdAt: "", updatedAt: "",
};

beforeEach(() => {
  state.cohorts = [cohort];
  state.config = { arbitrator: "0x00000000000000000000000000000000000000a9" };
  state.forms = [];
});

describe("CohortsPanel (SHI-333 rounds)", () => {
  it("lists each round with its share, recovery target, progress, status and a link to its page", () => {
    render(<CohortsPanel communityId={1} />);
    const row = screen.getByTestId("cohort-row-2");
    expect(row.textContent).toContain("10%");
    expect(row.textContent).toContain("150%");
    expect(row.textContent).toContain("500 / 1000");
    expect(row.textContent).toContain(t.statuses.OPEN);
    expect(row.textContent).toContain(`${t.project} #4`);
    expect(within(row).getByRole("link").getAttribute("href")).toBe("/communities/1/economy/cohorts/2");
  });

  it("creates a round through createRound with the RoundTerms struct and a project selector", () => {
    render(<CohortsPanel communityId={1} />);
    const form = state.forms.find((f) => f.functionName === "createRound")!;
    expect(form.fields.find((f) => f.name === "projectId")!.options).toEqual([
      { value: "0", label: t.wholeCommunity },
      { value: "4", label: "#4 ipfs://hens" },
    ]);
    const [terms] = form.buildArgs({
      projectId: "4", sharePercent: "10", recoveryPercent: "150", targetAmount: "1000", minAmount: "400", deadline: "2027-01-01",
      objectionWindowDays: "7", document: "terms", tranchePercents: "100", dueDates: "", milestones: "",
    }) as [{ projectId: bigint; targetAmount: bigint; trancheBps: number[] }];
    expect(terms.projectId).toBe(4n);
    expect(terms.targetAmount).toBe(1_000_000_000n);
    expect(terms.trancheBps).toEqual([10000]);
    expect(() => form.buildArgs({ projectId: "0", sharePercent: "10", recoveryPercent: "150", targetAmount: "1", minAmount: "1", deadline: "2027-01-01", objectionWindowDays: "7", document: "x", tranchePercents: "60, 30", dueDates: "", milestones: "" })).toThrow(t.errors["tranches-sum"]);
  });

  it("asks for a positive minimum: no zero default, and a clear message when it is zero", () => {
    render(<CohortsPanel communityId={1} />);
    const form = state.forms.find((f) => f.functionName === "createRound")!;
    expect((form.fields.find((f) => f.name === "minAmount") as { defaultValue?: string }).defaultValue).toBeUndefined();
    const v = { projectId: "0", sharePercent: "10", recoveryPercent: "150", targetAmount: "1000", deadline: "2027-01-01", objectionWindowDays: "7", document: "x", tranchePercents: "100", dueDates: "", milestones: "" };
    expect(() => form.buildArgs({ ...v, minAmount: "0" })).toThrow(t.errors["invalid-minimum"]);
    expect(() => form.buildArgs({ ...v, minAmount: "0.000001", tranchePercents: "50, 50", dueDates: "2027-02-01", milestones: "m" })).toThrow(t.errors["minimum-too-small"]);
  });

  it("warns that rounds with milestones need the arbitrator, and says when there is none", () => {
    const { unmount } = render(<CohortsPanel communityId={1} />);
    expect(screen.getByText(t.arbitratorWarning)).toBeInTheDocument();
    expect(screen.queryByText(t.noArbitrator)).toBeNull();
    unmount();
    state.config = { arbitrator: null };
    render(<CohortsPanel communityId={1} />);
    expect(screen.getByText(t.noArbitrator)).toBeInTheDocument();
  });

  it("offers no cohort activation toggle (SHI-333 removed setCohortActive)", () => {
    render(<CohortsPanel communityId={1} />);
    expect(state.forms.map((f) => f.functionName)).toEqual(["createRound"]);
  });
});
