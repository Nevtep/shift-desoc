import { QueryClient } from "@tanstack/react-query";
import { HttpResponse, graphql } from "msw";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EngagementDrawJury } from "./engagement-draw-jury";
import type { ChainEngagement } from "../../lib/engagements/chain-state";
import { server } from "../../tests/unit/server";
import { fixtures } from "../../tests/unit/mocks/fixtures";
import { buildMockedHooks } from "../../tests/unit/mocks/wagmiMock";
import { mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";
import abiJson from "../../abis/Engagements.json";

const ENGAGEMENTS = "0x0000000000000000000000000000000000000008" as const;
const WALLET = "0x9999999999999999999999999999999999999999" as const;
const J1 = "0x00000000000000000000000000000000000000a1" as const;

const h = vi.hoisted(() => ({
  chain: { current: null as ChainEngagement | null },
  seed: { seedBlock: 100n as bigint | null, currentBlock: 105n as bigint | null },
  seedParams: null as null | { enabled: boolean },
  simulate: vi.fn(),
  write: vi.fn(),
  receipt: vi.fn()
}));

vi.mock("../../hooks/useEngagementChainState", () => ({
  useEngagementChainState: (params: { enabled: boolean }) => ({
    chain: params.enabled ? h.chain.current : null,
    isLoading: false,
    isError: false
  }),
  useJurySeedState: (params: { enabled: boolean }) => {
    h.seedParams = params;
    return { ...h.seed, isLoading: false, isError: false, refetch: vi.fn() };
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

const chainEngagement = (over: Partial<ChainEngagement> = {}): ChainEngagement => ({
  valuableActionId: 200,
  participant: "0xabc1230000000000000000000000000000000000",
  evidenceCid: "cid",
  status: "PENDING",
  createdAt: new Date("2024-04-01T00:00:00Z"),
  verifyDeadline: new Date(Date.now() + 3_600_000),
  jurors: [],
  approvals: 0,
  rejections: 0,
  resolved: false,
  ...over
});

const jurorsAssignedLog = () => ({
  address: ENGAGEMENTS,
  topics: encodeEventTopics({ abi: abiJson.abi, eventName: "JurorsAssigned", args: { engagementId: 50n } }),
  data: encodeAbiParameters([{ type: "address[]", name: "jurors" }], [[J1]])
});
const seedLog = (seedBlock: bigint) => ({
  address: ENGAGEMENTS,
  topics: encodeEventTopics({ abi: abiJson.abi, eventName: "JurySeedCommitted", args: { engagementId: 50n } }),
  data: encodeAbiParameters([{ type: "uint64", name: "seedBlock" }], [seedBlock])
});

function renderAction(props: { status?: string; indexedJurorCount?: number } = {}) {
  return renderWithProviders(
    <EngagementDrawJury
      communityId={84532}
      engagementId={50}
      status={props.status ?? "PENDING"}
      indexedJurorCount={props.indexedJurorCount ?? 0}
      pollIntervalMs={20}
      timeoutMs={400}
    />
  );
}

const drawButton = () => screen.findByRole("button", { name: /^Draw jury$/i });

describe("EngagementDrawJury", () => {
  afterEach(() => vi.restoreAllMocks());

  beforeEach(() => {
    h.chain.current = chainEngagement();
    h.seed.seedBlock = 100n;
    h.seed.currentBlock = 105n;
    h.seedParams = null;
    h.simulate.mockReset().mockResolvedValue({ request: {} });
    h.write.mockReset().mockResolvedValue("0xabcdef");
    h.receipt.mockReset().mockResolvedValue({ status: "success", logs: [jurorsAssignedLog()], blockNumber: 106n });
    mockWagmiHooks({ connected: true, address: WALLET });
  });

  it("shows an enabled Draw jury button for a PENDING engagement without jurors once the seed block has passed", async () => {
    renderAction();
    expect(await drawButton()).toBeEnabled();
    expect(screen.getByText(/Anyone can draw the jury/i)).toBeInTheDocument();
  });

  it("is disabled with a text reason and the blocks left while the seed block is not reached", async () => {
    h.seed.currentBlock = 98n;
    renderAction();
    expect(await drawButton()).toBeDisabled();
    expect(screen.getByText("Seed block not reached yet (3 blocks left)")).toBeInTheDocument();
  });

  it("uses the singular form for one block left", async () => {
    h.seed.currentBlock = 100n;
    renderAction();
    expect(await drawButton()).toBeDisabled();
    expect(screen.getByText("Seed block not reached yet (1 block left)")).toBeInTheDocument();
  });

  it("is disabled with a reason while the seed block is still being read", async () => {
    h.seed.seedBlock = null;
    renderAction();
    expect(await drawButton()).toBeDisabled();
    expect(screen.getByText(/Reading the seed block/i)).toBeInTheDocument();
  });

  it.each(["APPROVED", "REJECTED", "REVOKED"])("is hidden when the indexed status is %s", (status) => {
    renderAction({ status });
    expect(screen.queryByRole("button", { name: /Draw jury/i })).not.toBeInTheDocument();
    expect(h.seedParams?.enabled).toBe(false);
  });

  it("is hidden when the chain already lists jurors", () => {
    h.chain.current = chainEngagement({ jurors: [J1] });
    renderAction();
    expect(screen.queryByRole("button", { name: /Draw jury/i })).not.toBeInTheDocument();
  });

  it("is hidden when the indexer already projected jurors", () => {
    renderAction({ indexedJurorCount: 3 });
    expect(screen.queryByRole("button", { name: /Draw jury/i })).not.toBeInTheDocument();
  });

  it("is hidden when the chain status is no longer pending or the chain read is unavailable", () => {
    h.chain.current = chainEngagement({ status: "REJECTED", resolved: true });
    const { unmount } = renderAction();
    expect(screen.queryByRole("button", { name: /Draw jury/i })).not.toBeInTheDocument();
    unmount();
    h.chain.current = null;
    renderAction();
    expect(screen.queryByRole("button", { name: /Draw jury/i })).not.toBeInTheDocument();
  });

  it("asks for a wallet when disconnected (permissionless otherwise: any connected wallet may press it)", async () => {
    mockWagmiHooks({ connected: false });
    renderAction();
    expect(await drawButton()).toBeDisabled();
    expect(screen.getByText(/Connect a wallet to draw the jury/i)).toBeInTheDocument();
  });

  it("simulates selectJurors with the compiled ABI before sending, with no gas override", async () => {
    renderAction();
    await userEvent.click(await drawButton());

    await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
    const simArgs = h.simulate.mock.calls[0][0];
    expect(simArgs).toMatchObject({ address: ENGAGEMENTS, functionName: "selectJurors", args: [50n], account: WALLET });
    expect(simArgs.abi).toBe(abiJson.abi);
    expect(h.simulate.mock.invocationCallOrder[0]).toBeLessThan(h.write.mock.invocationCallOrder[0]);
    expect(h.write.mock.calls[0][0]).toMatchObject({ address: ENGAGEMENTS, functionName: "selectJurors", args: [50n] });
    expect(h.write.mock.calls[0][0]).not.toHaveProperty("gas");
  });

  it("confirms Jury drawn, invalidates the engagement queries and shows the indexed panel once projected", async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    let calls = 0;
    server.use(
      graphql.query("Engagement", () => {
        calls += 1;
        return HttpResponse.json({
          data: {
            engagement: fixtures.engagement,
            jurors: { items: calls >= 4 ? fixtures.engagementJurors : [] },
            appeals: { items: [] }
          }
        });
      })
    );
    renderAction();
    await userEvent.click(await drawButton());

    expect(await screen.findByText(/Jury drawn\. The panel is now assigned on-chain/i)).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "0xabcdef" })).toHaveAttribute("href", "https://sepolia.basescan.org/tx/0xabcdef");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["engagement"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["engagement-jury"] });
    expect(await screen.findByText(/Jury drawn and indexed/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Draw jury$/i })).not.toBeInTheDocument();
  });

  it("says the indexer has not caught up when it never projects the panel", async () => {
    server.use(
      graphql.query("Engagement", () =>
        HttpResponse.json({ data: { engagement: fixtures.engagement, jurors: { items: [] }, appeals: { items: [] } } })
      )
    );
    renderAction();
    await userEvent.click(await drawButton());
    expect(await screen.findByText(/indexer has not caught up/i)).toBeInTheDocument();
  });

  it("reports a re-armed draw when only JurySeedCommitted is in the receipt, and keeps the button available", async () => {
    h.receipt.mockResolvedValue({ status: "success", logs: [seedLog(900n)], blockNumber: 898n });
    renderAction();
    await userEvent.click(await drawButton());

    expect(await screen.findByText("The seed expired; the draw was re-armed. Try again after block 900.")).toBeInTheDocument();
    expect(screen.queryByText(/Jury drawn/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Draw jury$/i })).toBeInTheDocument();
  });

  it("explains Insufficient jurors selected, links to the verifiers page and never sends", async () => {
    h.simulate.mockRejectedValue(
      Object.assign(new Error("boom"), { shortMessage: "execution reverted: Insufficient jurors selected" })
    );
    renderAction();
    await userEvent.click(await drawButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(/not enough eligible verifiers: add verifiers first/i);
    expect(screen.getByRole("link", { name: /Go to verifiers/i })).toHaveAttribute("href", "/communities/84532/verifiers");
    expect(h.write).not.toHaveBeenCalled();
  });

  it("shows a readable error when the transaction reverts on-chain", async () => {
    h.receipt.mockResolvedValue({ status: "reverted", logs: [], blockNumber: 1n });
    renderAction();
    await userEvent.click(await drawButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(/reverted on-chain/i);
  });
});
