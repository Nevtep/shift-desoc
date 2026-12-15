import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const GOVERNOR = "0x00000000000000000000000000000000000000e5";

const state = vi.hoisted(() => ({ numerator: 51n, fails: false }));
const client = {
  readContract: async ({ functionName }: { functionName: string }) => {
    if (state.fails) throw new Error("rpc");
    return functionName === "quorumNumerator" ? state.numerator : 100n;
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
});

describe("QuorumRule (SHI-285)", () => {
  it.each([
    ["en", /Quorum: 51% .*For \+ Abstain.*Against does not count/],
    ["es", /Quórum: 51% .*A favor \+ Abstención.*En contra no cuenta/],
  ] as const)("shows the 51%% participation quorum read from the Governor (%s)", async (locale, text) => {
    render(<QuorumRule communityId={1} locale={locale} />, { wrapper });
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
