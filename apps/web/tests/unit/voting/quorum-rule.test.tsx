import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const GOVERNOR = "0x00000000000000000000000000000000000000e5";

const state = vi.hoisted(() => ({ numerator: 51n, fails: false, atSnapshot: 4n, snapshot: 900n, calls: [] as string[] }));
const client = {
  readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
    if (state.fails) throw new Error("rpc");
    state.calls.push(`${functionName}(${(args ?? []).join(",")})`);
    if (functionName === "proposalSnapshot") return state.snapshot;
    if (functionName === "quorumNumerator") return args?.length ? state.atSnapshot : state.numerator;
    return 100n;
  },
};

vi.mock("wagmi", () => ({ useChainId: () => 84532, usePublicClient: () => client }));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: { governor: GOVERNOR } }) }));

import { QuorumRule } from "../../../components/governance/quorum-rule";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

beforeEach(() => {
  state.numerator = 51n;
  state.fails = false;
  state.snapshot = 900n;
  state.calls = [];
});

describe("QuorumRule (SHI-285)", () => {
  it.each([
    ["en", /Quorum: 51% .*For \+ Abstain.*Against does not count/],
    ["es", /Quórum: 51% .*A favor \+ Abstención.*En contra no cuenta/],
  ] as const)("shows the 51%% participation quorum read from the Governor (%s)", async (locale, text) => {
    render(<QuorumRule communityId={1} locale={locale} multiChoice={false} />, { wrapper });
    await waitFor(() => expect(screen.getByTestId("quorum-rule").textContent).toMatch(text));
    expect(screen.getByTestId("quorum-rule").textContent).not.toContain("updateQuorumNumerator");
  });

  it("shows the real value of a community that differs from 51% and how it changes", async () => {
    state.numerator = 4n;
    render(<QuorumRule communityId={1} locale="en" />, { wrapper });
    await waitFor(() => expect(screen.getByTestId("quorum-rule").textContent).toMatch(/Quorum: 4% /));
    expect(screen.getByTestId("quorum-rule").textContent).toContain("updateQuorumNumerator");
  });

  it("never presents a default as the community value when the read fails", async () => {
    state.fails = true;
    render(<QuorumRule communityId={1} locale="en" />, { wrapper });
    await waitFor(() => expect(screen.getByTestId("quorum-rule").textContent).toMatch(/could not be read/));
    expect(screen.getByTestId("quorum-rule").textContent).not.toMatch(/Quorum: \d/);
  });
});

describe("QuorumRule participation rule per voting mode (ShiftGovernor._quorumReached)", () => {
  const text = async (multiChoice: boolean | null) => {
    render(<QuorumRule communityId={1} locale="en" multiChoice={multiChoice} />, { wrapper });
    await waitFor(() => expect(screen.getByTestId("quorum-rule").textContent).toMatch(/Quorum: 51%/));
    return screen.getByTestId("quorum-rule").textContent ?? "";
  };

  it("counts For + Abstain for binary proposals only", async () => {
    const out = await text(false);
    expect(out).toContain("For + Abstain");
    expect(out).not.toMatch(/multi-choice/i);
  });

  it("counts every ballot's full voting power for multi-choice proposals", async () => {
    const out = await text(true);
    expect(out).toMatch(/every ballot counts its full voting power, however it is split/);
    expect(out).not.toContain("For + Abstain");
  });

  it("describes both when the mode is not known", async () => {
    const out = await text(null);
    expect(out).toContain("For + Abstain");
    expect(out).toMatch(/multi-choice/i);
  });
});

describe("QuorumRule of one proposal", () => {
  it("shows the quorum at the proposal snapshot, not the current one", async () => {
    render(<QuorumRule communityId={1} locale="en" proposalId={7n} multiChoice={false} />, { wrapper });
    await waitFor(() => expect(screen.getByTestId("quorum-rule").textContent).toMatch(/Quorum: 4% /));
    expect(state.calls).toContain("proposalSnapshot(7)");
    expect(state.calls).toContain("quorumNumerator(900)");
    expect(state.calls).not.toContain("quorumNumerator()");
    expect(screen.getByTestId("quorum-rule").textContent).not.toContain("updateQuorumNumerator");
  });

  it.each([
    ["the proposal has no snapshot", 7n, 0n],
    ["the proposal id is unknown", null, 900n],
  ] as const)("never falls back to the current quorum when %s", async (_why, proposalId, snapshot) => {
    state.snapshot = snapshot;
    render(<QuorumRule communityId={1} locale="en" proposalId={proposalId} />, { wrapper });
    await waitFor(() => expect(screen.getByTestId("quorum-rule").textContent).toMatch(/could not be read/));
    expect(screen.getByTestId("quorum-rule").textContent).not.toMatch(/Quorum: \d/);
  });
});
