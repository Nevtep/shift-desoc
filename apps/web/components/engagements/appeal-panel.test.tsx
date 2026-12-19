import { HttpResponse, http } from "msw";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AppealPanel } from "./appeal-panel";
import type { ChainAppeal } from "../../lib/engagements/chain-state";
import { server } from "../../tests/unit/server";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { buildMockedHooks } from "../../tests/unit/mocks/wagmiMock";
import { render } from "@testing-library/react";
import { TestWrapper, mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";
import abiJson from "../../abis/Engagements.json";

const ENGAGEMENTS = "0x0000000000000000000000000000000000000008" as const;
const WALLET = "0x9999999999999999999999999999999999999999" as const;
const OTHER = "0x00000000000000000000000000000000000000b2" as const;
const THIRD = "0x00000000000000000000000000000000000000c3" as const;

const h = vi.hoisted(() => ({
  chain: { current: null as ChainAppeal | null },
  block: { current: 150n as bigint | null },
  params: null as null | { enabled: boolean },
  refetch: vi.fn(),
  simulate: vi.fn(),
  write: vi.fn(),
  receipt: vi.fn()
}));

vi.mock("../../hooks/useEngagementChainState", () => ({
  useAppealChainState: (params: { enabled: boolean }) => {
    h.params = params;
    return { chain: params.enabled ? h.chain.current : null, currentBlock: h.block.current, isLoading: false, isError: false, refetch: h.refetch };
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
  seedBlock: 100n,
  ...over
});

function indexerDetail(body: unknown | null, status = 200) {
  server.use(
    http.get(`${apiBaseUrl}/communities/84532/appeals/3`, () =>
      body === null ? HttpResponse.json({ error: "x" }, { status: 500 }) : HttpResponse.json(body, { status })
    )
  );
}

const assignedLog = () => ({
  address: ENGAGEMENTS,
  topics: encodeEventTopics({ abi: abiJson.abi, eventName: "AppealJurorsAssigned", args: { appealId: 3n, engagementId: 50n } }),
  data: encodeAbiParameters([{ type: "address[]", name: "jurors" }], [[WALLET]])
});

function renderPanel(status = "PENDING") {
  return renderWithProviders(<AppealPanel communityId={84532} appeal={{ appealId: 3, status }} />);
}

describe("AppealPanel", () => {
  beforeEach(() => {
    h.chain.current = chainAppeal();
    h.block.current = 150n;
    h.params = null;
    h.refetch.mockReset().mockResolvedValue(undefined);
    h.simulate.mockReset().mockResolvedValue({ request: {} });
    h.write.mockReset().mockResolvedValue("0xfeed");
    h.receipt.mockReset().mockResolvedValue({ status: "success", logs: [assignedLog()], blockNumber: 151n });
    mockWagmiHooks({ connected: true, address: WALLET });
    indexerDetail({ appealId: 3, status: "PENDING", jurors: [] });
  });

  describe("no panel yet", () => {
    it("offers Draw appeal panel to any wallet once block.number > seedBlock", async () => {
      renderPanel();
      expect(await screen.findByRole("button", { name: /Draw appeal panel/i })).toBeEnabled();
    });

    it("disables it with the blocks left while the seed block is not reached", async () => {
      h.block.current = 99n;
      renderPanel();
      expect(await screen.findByRole("button", { name: /Draw appeal panel/i })).toBeDisabled();
      expect(screen.getByText("Seed block not reached yet (2 blocks left)")).toBeInTheDocument();
    });

    it("is disabled with a reason when the seed block (public getter) cannot be read", async () => {
      h.chain.current = chainAppeal({ seedBlock: null });
      renderPanel();
      expect(await screen.findByRole("button", { name: /Draw appeal panel/i })).toBeDisabled();
      expect(screen.getByText(/Reading the seed block/i)).toBeInTheDocument();
    });

    it("asks for a wallet when disconnected", async () => {
      mockWagmiHooks({ connected: false });
      renderPanel();
      expect(await screen.findByRole("button", { name: /Draw appeal panel/i })).toBeDisabled();
      expect(screen.getByText(/Connect a wallet to continue/i)).toBeInTheDocument();
    });

    it("simulates selectAppealJurors with the compiled ABI, then confirms the drawn panel and refreshes reads", async () => {
      renderPanel();
      await userEvent.click(await screen.findByRole("button", { name: /Draw appeal panel/i }));

      await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
      const sim = h.simulate.mock.calls[0][0];
      expect(sim).toMatchObject({ address: ENGAGEMENTS, functionName: "selectAppealJurors", args: [3n], account: WALLET });
      expect(sim.abi).toBe(abiJson.abi);
      expect(h.simulate.mock.invocationCallOrder[0]).toBeLessThan(h.write.mock.invocationCallOrder[0]);
      expect(h.write.mock.calls[0][0]).not.toHaveProperty("gas");
      expect(await screen.findByText(/Panel drawn/i)).toBeInTheDocument();
      expect(h.refetch).toHaveBeenCalled();
    });

    it("detects a silent re-arm (no AppealJurorsAssigned in the receipt) and says when to retry", async () => {
      h.receipt.mockResolvedValue({ status: "success", logs: [], blockNumber: 898n });
      renderPanel();
      await userEvent.click(await screen.findByRole("button", { name: /Draw appeal panel/i }));
      expect(
        await screen.findByText("The seed expired; the draw was re-armed (the contract emits no event). Try again after block 900.")
      ).toBeInTheDocument();
      expect(screen.queryByText(/Panel drawn/i)).not.toBeInTheDocument();
    });

    it("shows a readable reason and never sends when the simulation reverts", async () => {
      h.simulate.mockRejectedValue(Object.assign(new Error("x"), { shortMessage: "execution reverted: Insufficient jurors selected" }));
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      renderPanel();
      await userEvent.click(await screen.findByRole("button", { name: /Draw appeal panel/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/add verifiers first/i);
      expect(h.write).not.toHaveBeenCalled();
      expect(consoleError).not.toHaveBeenCalled();
    });
  });

  describe("no panel once the 7 days have passed", () => {
    const DAY = 86_400_000;
    const closeButton = { name: /Close appeal without a panel/i };
    const createdAgo = (ms: number) => chainAppeal({ createdAt: new Date(Date.now() - ms) });

    it("offers closing it, says the rejection stands, and still offers the draw", async () => {
      h.chain.current = createdAgo(7 * DAY + 60_000);
      renderPanel();
      expect(await screen.findByRole("button", closeButton)).toBeEnabled();
      expect(screen.getByText(/closing it keeps the rejection/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Draw appeal panel/i })).toBeEnabled();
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

    it("lists each juror with a text decision and the chain deadline", async () => {
      renderPanel();
      const table = await screen.findByRole("table", { name: /Appeal panel/i });
      const rows = within(table).getAllByRole("row").slice(1);
      expect(rows).toHaveLength(3);
      await waitFor(() => expect(within(table).getByText("Approved")).toBeInTheDocument());
      expect(within(table).getAllByText("Not voted yet")).toHaveLength(2);
      expect(screen.getByText(/Voting closes/i)).toBeInTheDocument();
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
