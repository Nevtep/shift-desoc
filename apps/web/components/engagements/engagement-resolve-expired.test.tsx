import { HttpResponse, graphql } from "msw";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EngagementResolveExpired } from "./engagement-resolve-expired";
import type { ChainEngagement } from "../../lib/engagements/chain-state";
import { server } from "../../tests/unit/server";
import { fixtures } from "../../tests/unit/mocks/fixtures";
import { buildMockedHooks } from "../../tests/unit/mocks/wagmiMock";
import { mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";
import abiJson from "../../abis/Engagements.json";

const ENGAGEMENTS = "0x0000000000000000000000000000000000000008" as const;

const h = vi.hoisted(() => ({
  chain: { current: null as ChainEngagement | null },
  lastParams: null as null | { enabled: boolean },
  simulate: vi.fn(),
  write: vi.fn(),
  receipt: vi.fn()
}));

vi.mock("../../hooks/useEngagementChainState", () => ({
  useEngagementChainState: (params: { enabled: boolean }) => {
    h.lastParams = params;
    return { chain: params.enabled ? h.chain.current : null, isLoading: false, isError: false };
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

const pastDeadline = new Date(Date.now() - 60_000);
const futureDeadline = new Date(Date.now() + 3_600_000);

const chainEngagement = (over: Partial<ChainEngagement> = {}): ChainEngagement => ({
  valuableActionId: 200,
  participant: "0xabc1230000000000000000000000000000000000",
  evidenceCid: "cid",
  status: "PENDING",
  createdAt: new Date("2024-04-01T00:00:00Z"),
  verifyDeadline: pastDeadline,
  jurors: [],
  approvals: 0,
  rejections: 0,
  resolved: false,
  ...over
});

const WALLET = "0x9999999999999999999999999999999999999999" as const;

function renderAction(status = "PENDING") {
  return renderWithProviders(
    <EngagementResolveExpired communityId={84532} engagementId={50} status={status} pollIntervalMs={20} timeoutMs={400} />
  );
}

describe("EngagementResolveExpired", () => {
  beforeEach(() => {
    h.chain.current = chainEngagement();
    h.lastParams = null;
    h.simulate.mockReset().mockResolvedValue({ request: {} });
    h.write.mockReset().mockResolvedValue("0xabcdef");
    h.receipt.mockReset().mockResolvedValue({ status: "success", logs: [] });
    mockWagmiHooks({ connected: true, address: WALLET });
  });

  it("shows the action and explains it for a PENDING engagement past its deadline, for any wallet", async () => {
    renderAction();

    expect(await screen.findByRole("button", { name: /Expired, resolve/i })).toBeEnabled();
    expect(screen.getByText(/rejects the engagement/i)).toBeInTheDocument();
    expect(screen.getByText(/frees the participant's concurrent slot/i)).toBeInTheDocument();
    expect(screen.getByText(/participant can then appeal/i)).toBeInTheDocument();
  });

  it("is hidden before the verify deadline", () => {
    h.chain.current = chainEngagement({ verifyDeadline: futureDeadline });
    renderAction();
    expect(screen.queryByRole("button", { name: /Expired, resolve/i })).not.toBeInTheDocument();
  });

  it.each(["APPROVED", "REJECTED", "REVOKED"])("is hidden, and reads nothing, when status is %s", (status) => {
    renderAction(status);
    expect(screen.queryByRole("button", { name: /Expired, resolve/i })).not.toBeInTheDocument();
    expect(h.lastParams?.enabled).toBe(false);
  });

  it("is hidden when the chain read is not available", () => {
    h.chain.current = null;
    renderAction();
    expect(screen.queryByRole("button", { name: /Expired, resolve/i })).not.toBeInTheDocument();
  });

  it("asks for a wallet when disconnected", async () => {
    mockWagmiHooks({ connected: false });
    renderAction();
    expect(await screen.findByRole("button", { name: /Expired, resolve/i })).toBeDisabled();
    expect(screen.getByText(/Connect a wallet to resolve/i)).toBeInTheDocument();
  });

  it("simulates resolveExpired with the compiled ABI before sending, with no gas override", async () => {
    renderAction();
    await userEvent.click(await screen.findByRole("button", { name: /Expired, resolve/i }));

    await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
    const simArgs = h.simulate.mock.calls[0][0];
    expect(simArgs).toMatchObject({
      address: ENGAGEMENTS,
      functionName: "resolveExpired",
      args: [50n],
      account: WALLET
    });
    expect(simArgs.abi).toBe(abiJson.abi);
    expect(h.simulate.mock.invocationCallOrder[0]).toBeLessThan(h.write.mock.invocationCallOrder[0]);
    expect(h.write.mock.calls[0][0]).toMatchObject({ address: ENGAGEMENTS, functionName: "resolveExpired", args: [50n] });
    expect(h.write.mock.calls[0][0]).not.toHaveProperty("gas");
  });

  it("shows a readable revert and never sends when the simulation reverts", async () => {
    h.simulate.mockRejectedValue(
      Object.assign(new Error("boom"), { shortMessage: "execution reverted: Verification deadline not reached" })
    );
    renderAction();
    await userEvent.click(await screen.findByRole("button", { name: /Expired, resolve/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/verification window has not ended/i);
    expect(h.write).not.toHaveBeenCalled();
  });

  it("shows a readable error when the transaction reverts on-chain", async () => {
    h.receipt.mockResolvedValue({ status: "reverted", logs: [] });
    renderAction();
    await userEvent.click(await screen.findByRole("button", { name: /Expired, resolve/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/reverted on-chain/i);
    expect(screen.queryByText(/waiting for indexer/i)).not.toBeInTheDocument();
  });

  it("shows the pending-indexer state with the tx hash, then the Rejected outcome once projected", async () => {
    let calls = 0;
    server.use(
      graphql.query("Engagement", () => {
        calls += 1;
        const status = calls >= 10 ? "REJECTED" : "PENDING";
        return HttpResponse.json({
          data: {
            engagement: { ...fixtures.engagement, status, resolvedTxHash: calls >= 10 ? "0xabcdef" : null },
            jurors: { items: [] },
            appeals: { items: [] }
          }
        });
      })
    );
    renderAction();
    await userEvent.click(await screen.findByRole("button", { name: /Expired, resolve/i }));

    expect(await screen.findByRole("link", { name: "0xabcdef" })).toHaveAttribute(
      "href",
      "https://sepolia.basescan.org/tx/0xabcdef"
    );
    expect(await screen.findByText(/Confirmed on-chain, waiting for indexer/i)).toBeInTheDocument();
    expect(await screen.findByText(/Resolved as Rejected/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Expired, resolve/i })).not.toBeInTheDocument();
  });

  it("falls back to the chain-confirmed outcome when the indexer never catches up", async () => {
    server.use(
      graphql.query("Engagement", () =>
        HttpResponse.json({
          data: { engagement: fixtures.engagement, jurors: { items: [] }, appeals: { items: [] } }
        })
      )
    );
    renderAction();
    await userEvent.click(await screen.findByRole("button", { name: /Expired, resolve/i }));

    expect(await screen.findByText(/indexer has not caught up/i)).toBeInTheDocument();
  });
});
