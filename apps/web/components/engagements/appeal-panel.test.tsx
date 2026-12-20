import { HttpResponse, http } from "msw";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AppealPanel } from "./appeal-panel";
import type { ChainAppeal } from "../../lib/engagements/chain-state";
import { server } from "../../tests/unit/server";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { buildMockedHooks } from "../../tests/unit/mocks/wagmiMock";
import { render } from "@testing-library/react";
import { TestWrapper, mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";

const ENGAGEMENTS = "0x0000000000000000000000000000000000000008" as const;
const WALLET = "0x9999999999999999999999999999999999999999" as const;
const OTHER = "0x00000000000000000000000000000000000000b2" as const;
const THIRD = "0x00000000000000000000000000000000000000c3" as const;

const h = vi.hoisted(() => ({
  chain: { current: null as ChainAppeal | null },
  params: null as null | { enabled: boolean },
  refetch: vi.fn(),
  simulate: vi.fn(),
  write: vi.fn(),
  receipt: vi.fn()
}));

vi.mock("../../hooks/useEngagementChainState", () => ({
  useAppealChainState: (params: { enabled: boolean }) => {
    h.params = params;
    return { chain: params.enabled ? h.chain.current : null, isLoading: false, isError: false, refetch: h.refetch };
  }
}));

vi.mock("../../hooks/useCommunityModules", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../hooks/useCommunityModules")>();
  return {
    ...actual,
    useCommunityModules: () => ({
      modules: { engagementsManager: ENGAGEMENTS },
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null
    })
  };
});

vi.mock("wagmi", async () => {
  const actual = await vi.importActual<typeof import("wagmi")>("wagmi");
  return {
    ...actual,
    useAccount: () => buildMockedHooks().account,
    useChainId: () => buildMockedHooks().chainId,
    useWriteContract: () => ({ writeContractAsync: h.write, isPending: false, error: null }),
    usePublicClient: () => ({ simulateContract: h.simulate, waitForTransactionReceipt: h.receipt })
  };
});

const future = () => new Date(Date.now() + 3_600_000);
const chainAppeal = (over: Partial<ChainAppeal> = {}): ChainAppeal => ({
  engagementId: 50,
  appellant: "0xabc1230000000000000000000000000000000000",
  status: "PENDING",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  deadline: new Date(0),
  jurors: [],
  approvals: 0,
  rejections: 0,
  resolved: false,
  ...over
});

function indexerDetail(body: unknown | null, status = 200) {
  server.use(
    http.get(`${apiBaseUrl}/communities/84532/appeals/3`, () =>
      body === null ? HttpResponse.json({ error: "x" }, { status: 500 }) : HttpResponse.json(body, { status })
    )
  );
}

function renderPanel(status = "PENDING") {
  return renderWithProviders(<AppealPanel communityId={84532} appeal={{ appealId: 3, status }} />);
}

describe("AppealPanel", () => {
  beforeEach(() => {
    h.chain.current = chainAppeal();
    h.params = null;
    h.refetch.mockReset().mockResolvedValue(undefined);
    h.simulate.mockReset().mockResolvedValue({ request: {} });
    h.write.mockReset().mockResolvedValue("0xfeed");
    h.receipt.mockReset().mockResolvedValue({ status: "success", logs: [], blockNumber: 151n });
    mockWagmiHooks({ connected: true, address: WALLET });
    indexerDetail({ appealId: 3, status: "PENDING", jurors: [] });
  });

  describe("no panel yet", () => {
    const request = (status: string, engagementsAddress: string = ENGAGEMENTS) => ({
      appealId: 3, status: "PENDING", jurors: [],
      juryRequest: { engagementsAddress, randomness: OTHER, requestId: "57896044618658097711785492504343953926634992332820282019728792003956564819967", status }
    });
    const assign = { name: /Assign the jury/i };
    beforeEach(() => {
      h.chain.current = chainAppeal({ createdAt: new Date() });
    });

    it("says it is being drawn and offers nothing to press", async () => {
      indexerDetail(request("WAITING_NUMBER"));
      renderPanel();
      expect(await screen.findByText(/Drawing the jury at random/i)).toBeInTheDocument();
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
      expect(h.simulate).not.toHaveBeenCalled();
    });

    it("explains a delay", async () => {
      h.chain.current = chainAppeal({ createdAt: new Date(Date.now() - 600_000) });
      renderPanel();
      expect(await screen.findByText(/taking longer than usual/i)).toBeInTheDocument();
    });

    it("anyone can finish the assignment in the provider that got the request", async () => {
      indexerDetail(request("NUMBER_RECEIVED"));
      renderPanel();
      await userEvent.click(await screen.findByRole("button", assign));
      await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
      const call = { address: OTHER, functionName: "finishAssignment", args: [BigInt(request("").juryRequest.requestId)] };
      expect(h.write.mock.calls[0][0]).toMatchObject(call);
      expect(h.write.mock.calls[0][0]).not.toHaveProperty("value");
      expect(h.simulate.mock.calls[0][0]).toMatchObject({ ...call, account: WALLET });
      expect(await screen.findByText("Jury assigned.")).toBeInTheDocument();
      expect(h.refetch).toHaveBeenCalled();
    });

    it("is not offered while the contract would refuse it", async () => {
      indexerDetail(request("NUMBER_RECEIVED"));
      h.simulate.mockRejectedValue(new Error("reverted"));
      renderPanel();
      expect(await screen.findByText(/does not accept finishing the assignment/i)).toBeInTheDocument();
      expect(screen.queryByRole("button", assign)).not.toBeInTheDocument();
    });

    it("ignores the request of another contract with the same ids", async () => {
      indexerDetail(request("NUMBER_RECEIVED", THIRD));
      renderPanel();
      expect(await screen.findByText(/Drawing the jury at random/i)).toBeInTheDocument();
      expect(screen.queryByRole("button", assign)).not.toBeInTheDocument();
    });

    it("needs a wallet, and says so", async () => {
      mockWagmiHooks({ connected: false });
      indexerDetail(request("NUMBER_RECEIVED"));
      renderPanel();
      expect(await screen.findByRole("button", assign)).toBeDisabled();
      expect(screen.getByText(/Connect a wallet to assign the jury/i)).toBeInTheDocument();
    });
  });

  describe("no panel once the 7 days have passed", () => {
    const DAY = 86_400_000;
    const closeButton = { name: /Close appeal without a panel/i };
    const createdAgo = (ms: number) => chainAppeal({ createdAt: new Date(Date.now() - ms) });

    it("offers closing it, says the rejection stands, and that the panel can still arrive", async () => {
      h.chain.current = createdAgo(7 * DAY + 60_000);
      renderPanel();
      expect(await screen.findByRole("button", closeButton)).toBeEnabled();
      expect(screen.getByText(/closing it keeps the rejection/i)).toBeInTheDocument();
      expect(screen.getByText(/the panel can still arrive/i)).toBeInTheDocument();
    });

    it("shows from when it can be closed before that, without offering it", async () => {
      h.chain.current = createdAgo(7 * DAY - 60_000);
      renderPanel();
      const from = new Date(h.chain.current.createdAt.getTime() + 7 * DAY + 1000).toLocaleString();
      expect(await screen.findByText(new RegExp(`can be closed from`, "i"))).toHaveTextContent(from);
      expect(screen.queryByRole("button", closeButton)).not.toBeInTheDocument();
    });

    it("simulates resolveExpiredAppeal, sends it and confirms", async () => {
      h.chain.current = createdAgo(8 * DAY);
      renderPanel();
      await userEvent.click(await screen.findByRole("button", closeButton));
      await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
      expect(h.simulate.mock.calls[0][0]).toMatchObject({ functionName: "resolveExpiredAppeal", args: [3n] });
      expect(await screen.findByText(/Appeal resolved/i)).toBeInTheDocument();
    });

    it("explains the revert when chain time has not reached the 7 days", async () => {
      h.chain.current = createdAgo(7 * DAY + 2_000);
      h.simulate.mockRejectedValue(new Error("reverted. Error: AppealPanelNotDrawn()"));
      renderPanel();
      await userEvent.click(await screen.findByRole("button", closeButton));
      expect(await screen.findByRole("alert")).toHaveTextContent(/7 days have not passed on-chain yet/i);
      expect(h.write).not.toHaveBeenCalled();
    });

    it("asks for a wallet when disconnected", async () => {
      mockWagmiHooks({ connected: false });
      h.chain.current = createdAgo(8 * DAY);
      renderPanel();
      expect(await screen.findByRole("button", closeButton)).toBeDisabled();
    });
  });

  describe("panel drawn, voting open", () => {
    beforeEach(() => {
      h.chain.current = chainAppeal({ jurors: [WALLET, OTHER, THIRD], deadline: future() });
      indexerDetail({
        appealId: 3,
        status: "PENDING",
        panelDrawnAt: "2026-01-02T00:00:00Z",
        approvalsCount: 1,
        rejectionsCount: 0,
        jurors: [{ juror: OTHER, decision: "APPROVE", decidedAt: "2026-01-02T01:00:00Z" }]
      });
    });

    it("lists each juror with a text decision and the time left", async () => {
      renderPanel();
      const table = await screen.findByRole("table", { name: /Appeal panel/i });
      const rows = within(table).getAllByRole("row").slice(1);
      expect(rows).toHaveLength(3);
      await waitFor(() => expect(within(table).getByText("Approved")).toBeInTheDocument());
      expect(within(table).getAllByText("Not voted yet")).toHaveLength(2);
      expect(screen.getByText(/(59 min|1 h) left to vote/i)).toBeInTheDocument();
      expect(await screen.findByText("Votes: 1 approve / 0 reject")).toBeInTheDocument();
    });

    it("shows the vote pair to an assigned juror who has not voted, simulating voteAppeal before sending", async () => {
      renderPanel();
      await userEvent.click(await screen.findByRole("button", { name: /Vote approve/i }));
      await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
      expect(h.simulate.mock.calls[0][0]).toMatchObject({ functionName: "voteAppeal", args: [3n, true], account: WALLET });
      expect(h.write.mock.calls[0][0]).toMatchObject({ functionName: "voteAppeal", args: [3n, true] });
      expect(await screen.findByText(/Vote sent/i)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Vote approve/i })).not.toBeInTheDocument();
    });

    it("keys the local vote marker by wallet: switching to another assigned juror shows their vote buttons", async () => {
      // A fresh element each time so React re-renders the same mounted panel (state survives).
      const ui = () => (
        <TestWrapper>
          <AppealPanel communityId={84532} appeal={{ appealId: 3, status: "PENDING" }} />
        </TestWrapper>
      );
      const view = render(ui());
      await userEvent.click(await screen.findByRole("button", { name: /Vote approve/i }));
      await screen.findByText(/Vote sent/i);
      expect(screen.queryByRole("button", { name: /Vote approve/i })).not.toBeInTheDocument();
      mockWagmiHooks({ connected: true, address: THIRD });
      view.rerender(ui());
      expect(await screen.findByRole("button", { name: /Vote approve/i })).toBeInTheDocument();
    });

    it("votes reject with false", async () => {
      renderPanel();
      await userEvent.click(await screen.findByRole("button", { name: /Vote reject/i }));
      await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
      expect(h.write.mock.calls[0][0]).toMatchObject({ args: [3n, false] });
    });

    it("hides the vote pair for a wallet that is not on the panel", async () => {
      mockWagmiHooks({ connected: true, address: "0x0000000000000000000000000000000000000dd1" });
      renderPanel();
      await screen.findByRole("table", { name: /Appeal panel/i });
      expect(screen.queryByRole("button", { name: /Vote approve/i })).not.toBeInTheDocument();
    });

    it("hides the vote pair once the indexer shows this juror already voted", async () => {
      indexerDetail({ appealId: 3, status: "PENDING", jurors: [{ juror: WALLET, decision: "REJECT" }] });
      renderPanel();
      await screen.findByText("Rejected", { selector: "td" });
      expect(screen.queryByRole("button", { name: /Vote approve/i })).not.toBeInTheDocument();
    });

    it("maps the already voted revert to a reason", async () => {
      h.simulate.mockRejectedValue(new Error("execution reverted: Juror already voted"));
      renderPanel();
      await userEvent.click(await screen.findByRole("button", { name: /Vote approve/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/already voted/i);
      expect(h.write).not.toHaveBeenCalled();
    });

    it("still lists the chain panel, flagged as not recorded, when the indexer is down", async () => {
      indexerDetail(null);
      renderPanel();
      const table = await screen.findByRole("table", { name: /Appeal panel/i });
      expect(within(table).getAllByText("Not recorded")).toHaveLength(3);
      expect(await screen.findByText(/could not be read from the indexer/i)).toBeInTheDocument();
    });
  });

  describe("deadline passed", () => {
    beforeEach(() => {
      h.chain.current = chainAppeal({ jurors: [WALLET, OTHER], deadline: new Date(Date.now() - 60_000) });
    });

    it("hides the vote pair and offers Resolve expired appeal to any wallet", async () => {
      mockWagmiHooks({ connected: true, address: "0x0000000000000000000000000000000000000dd1" });
      renderPanel();
      expect(await screen.findByRole("button", { name: /Resolve expired appeal/i })).toBeEnabled();
      expect(screen.queryByRole("button", { name: /Vote approve/i })).not.toBeInTheDocument();
      expect(screen.getByText(/Voting closed/i)).toBeInTheDocument();
    });

    it("simulates resolveExpiredAppeal before sending and confirms", async () => {
      renderPanel();
      await userEvent.click(await screen.findByRole("button", { name: /Resolve expired appeal/i }));
      await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
      expect(h.simulate.mock.calls[0][0]).toMatchObject({ functionName: "resolveExpiredAppeal", args: [3n] });
      expect(await screen.findByText(/Appeal resolved/i)).toBeInTheDocument();
    });

    it("shows the deadline-not-reached revert as a reason", async () => {
      h.simulate.mockRejectedValue(new Error("execution reverted: Appeal deadline not reached"));
      renderPanel();
      await userEvent.click(await screen.findByRole("button", { name: /Resolve expired appeal/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/deadline has not passed/i);
    });
  });

  describe("resolved", () => {
    it("shows the approved outcome from the indexed status without any chain read", async () => {
      indexerDetail({ appealId: 3, status: "APPROVED", jurors: [{ juror: WALLET, decision: "APPROVE" }] });
      renderPanel("APPROVED");
      expect(await screen.findByText("Appeal approved: engagement approved")).toBeInTheDocument();
      expect(h.params?.enabled).toBe(false);
      expect(screen.queryByRole("button", { name: /Vote|Draw|Resolve/i })).not.toBeInTheDocument();
    });

    it("shows the final rejection and keeps the recorded votes visible", async () => {
      indexerDetail({ appealId: 3, status: "REJECTED", jurors: [{ juror: WALLET, decision: "NO_VOTE" }] });
      renderPanel("REJECTED");
      expect(await screen.findByText("Appeal rejected: the rejection stands (final)")).toBeInTheDocument();
      expect(await screen.findByText("Did not vote")).toBeInTheDocument();
    });

    it("prefers the chain outcome when the indexer still says PENDING", async () => {
      h.chain.current = chainAppeal({ resolved: true, status: "APPROVED", jurors: [WALLET] });
      renderPanel("PENDING");
      expect(await screen.findByText("Appeal approved: engagement approved")).toBeInTheDocument();
    });
  });

  it("says the chain read is loading while a pending appeal has no chain data", async () => {
    h.chain.current = null;
    renderPanel();
    expect(await screen.findByText(/Reading the appeal from the chain/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Draw|Vote|Resolve/i })).not.toBeInTheDocument();
  });
});
