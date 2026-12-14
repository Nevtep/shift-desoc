import { HttpResponse, graphql } from "msw";
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EngagementDetail } from "./engagement-detail";
import { server } from "../../tests/unit/server";
import { mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";
import { fixtures } from "../../tests/unit/mocks/fixtures";
import { buildMockedHooks } from "../../tests/unit/mocks/wagmiMock";
import type { ChainEngagement } from "../../lib/engagements/chain-state";

const h = vi.hoisted(() => ({ chain: { current: null as ChainEngagement | null }, voted: { current: false as boolean | undefined } }));

vi.mock("../../hooks/useEngagementChainState", () => ({
  useJurySeedState: () => ({ seedBlock: null, currentBlock: null, isLoading: false, isError: false, refetch: () => undefined }),
  useAppealChainState: () => ({ chain: null, currentBlock: null, isLoading: false, isError: false, refetch: async () => undefined }),
  useEngagementChainState: () => ({ chain: h.chain.current, isLoading: false, isError: false })
}));

vi.mock("wagmi", async () => {
  const actual = await vi.importActual<typeof import("wagmi")>("wagmi");
  return {
    ...actual,
    useAccount: () => buildMockedHooks().account,
    useChainId: () => buildMockedHooks().chainId,
    useWriteContract: () => buildMockedHooks().writeContract,
    useReadContract: () => ({ data: h.voted.current, isLoading: false, isError: false }),
    usePublicClient: () => undefined
  };
});

const chainFor = (jurors: string[], over: Partial<ChainEngagement> = {}): ChainEngagement => ({
  valuableActionId: 1,
  participant: "0xabc1230000000000000000000000000000000000",
  evidenceCid: "cid",
  status: "PENDING",
  createdAt: new Date(0),
  verifyDeadline: new Date(Date.now() + 3_600_000),
  jurors,
  approvals: 0,
  rejections: 0,
  resolved: false,
  ...over
});

beforeEach(() => {
  h.chain.current = chainFor([fixtures.engagementJurors[0].juror]);
  h.voted.current = false;
});

describe("EngagementDetail", () => {
  it("renders metadata, evidence, and juror table", async () => {
    mockWagmiHooks({ connected: true });
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);

    expect(await screen.findByText(/Engagement 50/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Evidence" })).toBeInTheDocument();
    expect(screen.getByText(/Juror Panel/i)).toBeInTheDocument();
    expect(await screen.findByText(fixtures.engagement.participant)).toBeInTheDocument();
    expect(await screen.findByText(fixtures.engagementJurors[0].juror)).toBeInTheDocument();
  });

  it("shows a not-indexed-yet state when the projection has no row", async () => {
    h.chain.current = null;
    mockWagmiHooks({ connected: true });
    renderWithProviders(<EngagementDetail engagementId="84532:999" />);

    expect(await screen.findByText(/not indexed yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/Failed to load engagement/i)).not.toBeInTheDocument();
  });

  it("rejects ids that are not the composite community:engagement id", async () => {
    mockWagmiHooks({ connected: true });
    renderWithProviders(<EngagementDetail engagementId="50" />);

    expect(await screen.findByText(/not a valid engagement id/i)).toBeInTheDocument();
  });

  it("links related proposals to the community-scoped list", async () => {
    mockWagmiHooks({ connected: true });
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);

    const link = await screen.findByRole("link", { name: /View related governance proposals/i });
    expect(link).toHaveAttribute(
      "href",
      expect.stringMatching(/^\/communities\/\d+\/governance\/proposals\?engagementId=/)
    );
  });

  it("gates verification when disconnected", async () => {
    mockWagmiHooks({ connected: false });
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);

    const submit = await screen.findByRole("button", { name: /Submit verification/i });
    expect(submit).toBeDisabled();
    expect(screen.getByText(/Connect a wallet to verify/i)).toBeInTheDocument();
  });

  it("shows juror warning when connected but not assigned", async () => {
    mockWagmiHooks({ connected: true, address: "0x9999999999999999999999999999999999999999" });
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);

    expect(await screen.findByText(/not an assigned juror/i)).toBeInTheDocument();
  });

  describe("SHI-151 blocked states mirror the contract guards", () => {
    const juror = fixtures.engagementJurors[0].juror as `0x${string}`;
    const participant = fixtures.engagement.participant as `0x${string}`;

    async function blocked(account: `0x${string}`, text: RegExp) {
      mockWagmiHooks({ connected: true, address: account });
      renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Submit verification/i })).toBeDisabled();
    }

    it("blocks the participant", async () => {
      h.chain.current = chainFor([juror, fixtures.engagement.participant]);
      await blocked(participant, /cannot verify their own engagement/i);
    });

    it("blocks a juror who already voted", async () => {
      h.voted.current = true;
      await blocked(juror, /already voted/i);
    });

    it("blocks after the verification deadline", async () => {
      h.chain.current = chainFor([juror], { verifyDeadline: new Date(Date.now() - 1000) });
      await blocked(juror, /verification window has ended/i);
    });

    it("does not claim eligibility when the chain read is unavailable", async () => {
      h.chain.current = null;
      await blocked(juror, /Could not check on-chain/i);
    });
  });

  describe("verify gating by indexer status", () => {
    const juror = fixtures.engagementJurors[0].juror as `0x${string}`;

    function useStatus(status: string) {
      server.use(
        graphql.query("Engagement", () =>
          HttpResponse.json({
            data: {
              engagement: { ...fixtures.engagement, status },
              jurors: { items: fixtures.engagementJurors }
            }
          })
        )
      );
    }

    it("enables verification for an assigned juror while PENDING", async () => {
      mockWagmiHooks({ connected: true, address: juror });
      useStatus("PENDING");
      renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);

      expect(await screen.findByRole("button", { name: /Submit verification/i })).toBeEnabled();
      expect(screen.getByText("Pending", { selector: "dd" })).toBeInTheDocument();
    });

    it.each([
      ["APPROVED", "Approved"],
      ["REJECTED", "Rejected"],
      ["REVOKED", "Revoked"]
    ])("disables verification and labels %s", async (status, label) => {
      mockWagmiHooks({ connected: true, address: juror });
      useStatus(status);
      renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);

      expect(await screen.findByRole("button", { name: /Submit verification/i })).toBeDisabled();
      expect(screen.getByText(label, { selector: "dd" })).toBeInTheDocument();
    });
  });

  it("shows error state on failure", async () => {
    const originalError = console.error;
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
      if (typeof args[0] === "string" && args[0].includes("Cannot update a component")) {
        return;
      }
      originalError(...args);
    });

    server.use(graphql.query("Engagement", () => HttpResponse.json({ errors: [{ message: "nope" }] })));

    renderWithProviders(<EngagementDetail engagementId="84532:404" />);

    expect(await screen.findAllByText(/Failed to load engagement/i)).not.toHaveLength(0);

    errorSpy.mockRestore();
  });
});
