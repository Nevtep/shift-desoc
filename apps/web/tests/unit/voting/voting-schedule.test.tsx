import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const OPENS = 1_800_000_000n;
const CLOSES = OPENS + 432_000n;

const state = vi.hoisted(() => ({ mode: "mode=timestamp", proposalState: 1, snapshot: 0n, deadline: 0n, fails: false, calls: [] as string[] }));
const client = {
  readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
    state.calls.push(`${functionName}(${(args ?? []).join(",")})`);
    if (state.fails) throw new Error("rpc");
    if (functionName === "CLOCK_MODE") return state.mode;
    if (functionName === "state") return state.proposalState;
    return functionName === "proposalSnapshot" ? state.snapshot : state.deadline;
  },
};

vi.mock("wagmi", () => ({ useChainId: () => 84532, usePublicClient: () => client }));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ modules: { governor: "0x00000000000000000000000000000000000000e5" } }),
}));

import { useProposalSchedule } from "../../../hooks/useProposalSchedule";
import { VotingSchedule } from "../../../components/governance/voting-schedule";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);
const shown = (seconds: bigint, locale: string) =>
  new Date(Number(seconds) * 1000).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });

beforeEach(() => {
  Object.assign(state, { mode: "mode=timestamp", proposalState: 1, snapshot: OPENS, deadline: CLOSES, fails: false, calls: [] });
});

describe("VotingSchedule (SHI-347)", () => {
  it.each([
    ["en", "en-US", "Voting opens", "Voting closes"],
    ["es", "es-ES", "Apertura de la votación", "Cierre de la votación"],
  ] as const)("shows when the Governor opens and closes the vote (%s)", async (locale, format, opens, closes) => {
    render(<VotingSchedule communityId={1} proposalId={7n} locale={locale} />, { wrapper });
    expect((await screen.findByText(opens)).nextElementSibling?.textContent).toBe(shown(OPENS, format));
    expect(screen.getByText(closes).nextElementSibling?.textContent).toBe(shown(CLOSES, format));
    expect(state.calls).toContain("proposalSnapshot(7)");
    expect(state.calls).toContain("proposalDeadline(7)");
  });

  it.each([
    ["the community counts blocks", { mode: "mode=blocknumber&from=default" }],
    ["the clock mode is not known", { mode: "" }],
    ["the proposal does not exist", { snapshot: 0n }],
    ["the proposal was cancelled", { proposalState: 2 }],
    ["the read fails", { fails: true }],
  ] as const)("shows no date when %s", async (_why, change) => {
    Object.assign(state, change);
    const { container } = render(<VotingSchedule communityId={1} proposalId={7n} locale="en" />, { wrapper });
    await waitFor(() => expect(state.calls).toContain("CLOCK_MODE()"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe("");
  });

  it.each([[0, true], [1, false]])("knows whether the vote is still to open (Governor state %i)", async (proposalState, pending) => {
    state.proposalState = proposalState;
    const { result } = renderHook(() => useProposalSchedule(1, 7n), { wrapper });
    await waitFor(() => expect(result.current?.pending).toBe(pending));
  });

  it("notices the opening of the vote on a page left open, then stops asking", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      state.proposalState = 0;
      const { result } = renderHook(() => useProposalSchedule(1, 7n), { wrapper });
      await waitFor(() => expect(result.current?.pending).toBe(true));
      state.proposalState = 1;
      await vi.advanceTimersByTimeAsync(31_000);
      await waitFor(() => expect(result.current?.pending).toBe(false));
      const calls = state.calls.length;
      await vi.advanceTimersByTimeAsync(120_000);
      expect(state.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads nothing while the proposal id is unknown", async () => {
    const { container } = render(<VotingSchedule communityId={1} proposalId={null} locale="en" />, { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe("");
    expect(state.calls).toEqual([]);
  });
});
