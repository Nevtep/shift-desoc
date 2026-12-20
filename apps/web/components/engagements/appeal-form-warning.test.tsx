import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EngagementLifecycle } from "./engagement-lifecycle";
import { fixtures } from "../../tests/unit/mocks/fixtures";
import { buildMockedHooks } from "../../tests/unit/mocks/wagmiMock";
import { mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";

const ELECTION = "0x000000000000000000000000000000000000000e";
const ENGAGEMENTS = "0x0000000000000000000000000000000000000008";
const REGISTRY = "0x000000000000000000000000000000000000000f";
const participant = fixtures.engagement.participant as `0x${string}`;
const who = (n: number) => `0x${n.toString(16).padStart(40, "a")}`;

type Read = { data: unknown; isSuccess: boolean; isLoading: boolean; isError: boolean };
const ok = (data: unknown): Read => ({ data, isSuccess: true, isLoading: false, isError: false });
const failed: Read = { data: undefined, isSuccess: false, isLoading: false, isError: true };
const loading: Read = { data: undefined, isSuccess: false, isLoading: true, isError: false };

const h = vi.hoisted(() => ({
  reads: {} as Record<string, unknown>,
  calls: [] as Array<{ address?: string; functionName: string; args?: readonly unknown[] }>,
  write: vi.fn(),
  publicClient: { simulateContract: vi.fn() }
}));

vi.mock("wagmi", async () => {
  const actual = await vi.importActual<typeof import("wagmi")>("wagmi");
  return {
    ...actual,
    useAccount: () => buildMockedHooks().account,
    useChainId: () => buildMockedHooks().chainId,
    useReadContract: (q: { address?: string; functionName: string; args?: readonly unknown[] }) => {
      h.calls.push(q);
      return h.reads[q.functionName] ?? { data: undefined, isSuccess: false, isLoading: true, isError: false };
    },
    useWriteContract: () => ({ writeContractAsync: h.write, isPending: false, error: null }),
    usePublicClient: () => h.publicClient
  };
});

vi.mock("../../hooks/useCommunityModules", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useCommunityModules")>()),
  useCommunityModules: () => ({
    modules: { engagementsManager: ENGAGEMENTS, verifierElection: ELECTION, valuableActionRegistry: REGISTRY }
  })
}));

/** Two original jurors, panels of three. */
function chain(eligible: string[]) {
  h.reads = {
    getEligibleVerifiers: ok([eligible, eligible.map(() => 1n)]),
    getEngagementJurors: ok([who(1), who(2)]),
    getValuableAction: ok({ panelSize: 3 })
  };
}

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();

const renderForm = (props: Partial<React.ComponentProps<typeof EngagementLifecycle>> = {}) =>
  renderWithProviders(
    <EngagementLifecycle engagement={{ ...fixtures.engagement, status: "REJECTED", resolvedAt: daysAgo(1) }} appeals={[]} {...props} />
  );

const WARNING = /not enough verifiers for an appeal panel/i;

describe("appeal form: warning when no panel could be drawn", () => {
  beforeEach(() => {
    mockWagmiHooks({ connected: true, address: participant });
    h.calls.length = 0;
    h.write.mockReset().mockResolvedValue("0xappeal");
    h.publicClient.simulateContract.mockReset().mockResolvedValue({});
  });

  it("is silent when exactly enough verifiers are left", async () => {
    chain([1, 2, 3, 4, 5].map(who));
    renderForm();
    await screen.findByRole("button", { name: /Submit appeal/i });
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
  });

  it("says how many are missing and what follows, without blocking the appeal", async () => {
    chain([1, 2, 3, 4].map(who));
    renderForm();
    const warning = await screen.findByText(WARNING);
    expect(warning).toHaveTextContent(/1 is missing/i);
    expect(warning).toHaveTextContent(/closed after 7 days and the rejection stands/i);

    await userEvent.type(screen.getByLabelText(/Appeal reason/i), "Please re-review");
    await userEvent.click(screen.getByRole("button", { name: /Submit appeal/i }));
    await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
  });

  it("does not count the participant when they are a verifier, whatever the address case", async () => {
    chain([who(1), who(2), who(3), who(4), participant.toUpperCase().replace("0X", "0x")]);
    renderForm();
    expect(await screen.findByText(WARNING)).toHaveTextContent(/1 is missing/i);
  });

  it("does not offer an appeal that the contract would refuse", async () => {
    chain([]);
    const late = renderForm({ engagement: { ...fixtures.engagement, status: "REJECTED", resolvedAt: daysAgo(8) } });
    await screen.findByRole("button", { name: /Submit appeal/i });
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
    late.unmount();

    const closed = { id: "1:9", appealId: 9, engagementId: 50, status: "REJECTED", reason: "r", submittedAt: daysAgo(8), txHash: "0x1" };
    renderForm({ appeals: [closed] as never });
    await screen.findByRole("button", { name: /Submit appeal/i });
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
  });

  it("reads the chain facts of this engagement", async () => {
    chain([]);
    renderForm();
    expect(await screen.findByText(WARNING)).toHaveTextContent(/3 are missing/i);
    expect(h.calls).toContainEqual(expect.objectContaining({ address: ELECTION, functionName: "getEligibleVerifiers" }));
    expect(h.calls).toContainEqual(expect.objectContaining({ address: ENGAGEMENTS, functionName: "getEngagementJurors", args: [50n] }));
    expect(h.calls).toContainEqual(expect.objectContaining({ address: REGISTRY, functionName: "getValuableAction", args: [200n] }));
  });

  it.each(["getEligibleVerifiers", "getEngagementJurors", "getValuableAction"])("claims nothing while %s is loading or after it fails", async (name) => {
    for (const read of [loading, failed]) {
      chain([]);
      h.reads[name] = read;
      const view = renderForm();
      await screen.findByRole("button", { name: /Submit appeal/i });
      expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
      view.unmount();
    }
  });
});
