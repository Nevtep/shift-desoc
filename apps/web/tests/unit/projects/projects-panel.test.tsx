import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const FACTORY = "0x00000000000000000000000000000000000000f1";
const ZERO = "0x0000000000000000000000000000000000000000";

const state = vi.hoisted(() => ({
  surface: { kind: "direct" } as { kind: string; reason?: string },
  execute: vi.fn(),
  projects: [] as unknown[],
  invalidate: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: state.invalidate }) }));

vi.mock("wagmi", () => ({ useChainId: () => 84532 }));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: { projectFactory: FACTORY } }) }));
vi.mock("../../../hooks/useProjects", () => ({ useProjects: () => ({ data: { communityId: 1, summary: { total: state.projects.length, creators: 1 }, projects: state.projects }, refetch: vi.fn() }) }));
vi.mock("../../../hooks/usePaymentToken", () => ({ usePaymentToken: () => ({ decimals: 6, symbol: "USDC" }) }));
vi.mock("../../../hooks/useWriteSurface", () => ({
  useWriteSurface: () => ({ surface: state.surface, execute: state.execute, hasProposalTarget: false, target: FACTORY, prepareProposal: () => false }),
}));

import { ProjectsPanel } from "../../../components/projects/projects-panel";
import { getProjectsI18n } from "../../../lib/i18n-projects";

const t = getProjectsI18n();
const project = (over: Record<string, unknown> = {}) => ({
  id: "1:1", projectId: "1", creator: "0xabc", cid: "ipfs://hens", token1155: ZERO, createdAt: "2026-01-01",
  status: "draft", goal: "2500000000", cohortId: "3", links: '["https://a.org"]', ...over,
});

beforeEach(() => {
  state.surface = { kind: "direct" };
  state.execute.mockReset().mockResolvedValue({ txHash: "0xhash" });
  state.projects = [project()];
  state.invalidate.mockReset();
  vi.useRealTimers();
});

describe("ProjectsPanel", () => {
  it("shows cohort, goal, status and links", () => {
    render(<ProjectsPanel communityId={1} />);
    const row = screen.getByTestId("project-1");
    expect(row.textContent).toContain(t.statuses.draft);
    expect(row.textContent).toContain("2500 USDC");
    expect(within(row).getByRole("link", { name: `${t.cohort} #3` }).getAttribute("href")).toBe("/communities/1/economy/cohorts");
    expect(within(row).getByRole("link", { name: "https://a.org" })).toBeTruthy();
  });

  it("calls create with the six contract arguments", async () => {
    render(<ProjectsPanel communityId={1} />);
    fireEvent.change(screen.getByLabelText(t.cid), { target: { value: "ipfs://new" } });
    fireEvent.change(screen.getByLabelText(`${t.goal} (USDC)`), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: t.create }));
    await waitFor(() => expect(state.execute).toHaveBeenCalledTimes(1));
    expect(state.execute.mock.calls[0][0]).toEqual(["ipfs://new", ZERO, 0n, 10_000_000n, [], 0]);
  });

  const refreshedKeys = () => state.invalidate.mock.calls.map((c) => c[0].queryKey);

  it.each([
    ["create", () => {
      fireEvent.change(screen.getByLabelText(t.cid), { target: { value: "ipfs://new" } });
      fireEvent.click(screen.getByRole("button", { name: t.create }));
    }],
    ["status change", () => fireEvent.click(screen.getByRole("button", { name: t.transitions.active }))],
  ] as const)("revalidates the list with bounded retries after a confirmed %s", async (_name, act_) => {
    vi.useFakeTimers();
    render(<ProjectsPanel communityId={1} />);
    act_();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.execute.mock.calls[0][1]).toMatchObject({ waitForReceipt: true });
    expect(state.invalidate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(refreshedKeys()).toEqual([["projects", 1]]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(refreshedKeys()).toEqual(Array(4).fill(["projects", 1]));
  });

  it("does not revalidate when the transaction fails", async () => {
    vi.useFakeTimers();
    state.execute.mockRejectedValue(new Error("reverted"));
    render(<ProjectsPanel communityId={1} />);
    fireEvent.click(screen.getByRole("button", { name: t.transitions.active }));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(state.invalidate).not.toHaveBeenCalled();
  });

  it("offers only valid status transitions and sends setProjectStatus(id, status)", async () => {
    render(<ProjectsPanel communityId={1} />);
    const row = within(screen.getByTestId("project-1"));
    expect(row.getAllByRole("button").map((b) => b.textContent)).toEqual([t.transitions.active, t.transitions.cancelled]);
    fireEvent.click(row.getByRole("button", { name: t.transitions.active }));
    await waitFor(() => expect(state.execute).toHaveBeenCalledWith([1n, 1], expect.objectContaining({ waitForReceipt: true })));
  });

  it("offers no action for a closed project", () => {
    state.projects = [project({ status: "cancelled" })];
    render(<ProjectsPanel communityId={1} />);
    expect(within(screen.getByTestId("project-1")).queryByRole("button")).toBeNull();
  });

  it("disables writes with a reason when the wallet cannot write", () => {
    state.surface = { kind: "disabled", reason: "wallet_disconnected" };
    render(<ProjectsPanel communityId={1} />);
    expect((screen.getByRole("button", { name: t.create }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: t.transitions.active }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText(t.walletDisconnected).length).toBeGreaterThan(0);
  });

  it("shows the calldata to propose when only the timelock can write", () => {
    state.surface = { kind: "proposal" };
    render(<ProjectsPanel communityId={1} />);
    fireEvent.click(screen.getByRole("button", { name: t.transitions.active }));
    expect(screen.getByRole("status").textContent).toContain(`target=${FACTORY} data=0x`);
    expect(state.execute).not.toHaveBeenCalled();
  });
});
