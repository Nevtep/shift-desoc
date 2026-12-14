import { HttpResponse, graphql } from "msw";
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EngagementDetail } from "./engagement-detail";
import { EngagementList } from "./engagement-list";
import type { ChainEngagement } from "../../lib/engagements/chain-state";
import { server } from "../../tests/unit/server";
import { fixtures } from "../../tests/unit/mocks/fixtures";
import { mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";

const chainState = vi.hoisted(() => ({ current: null as ChainEngagement | null }));

vi.mock("../../hooks/useEngagementChainState", () => ({
  useJurySeedState: () => ({ seedBlock: null, currentBlock: null, isLoading: false, isError: false, refetch: () => undefined }),
  useAppealChainState: () => ({ chain: null, currentBlock: null, isLoading: false, isError: false, refetch: async () => undefined }),
  useEngagementChainState: (params: { enabled: boolean }) => ({
    chain: params.enabled ? chainState.current : null,
    isLoading: false,
    isError: false
  })
}));

const chain = (over: Partial<ChainEngagement> = {}): ChainEngagement => ({
  valuableActionId: 200,
  participant: fixtures.engagement.participant,
  evidenceCid: "cid",
  status: "PENDING",
  createdAt: new Date("2024-04-01T00:00:00Z"),
  verifyDeadline: new Date("2024-04-08T00:00:00Z"),
  jurors: [],
  approvals: 0,
  rejections: 0,
  resolved: false,
  ...over
});

function indexerStatus(status: string) {
  server.use(
    graphql.query("Engagement", () =>
      HttpResponse.json({
        data: { engagement: { ...fixtures.engagement, status }, jurors: { items: fixtures.engagementJurors } }
      })
    ),
    graphql.query("Engagements", () =>
      HttpResponse.json({
        data: {
          engagements: {
            nodes: [{ ...fixtures.engagement, status }],
            pageInfo: { endCursor: null, hasNextPage: false }
          }
        }
      })
    )
  );
}

describe("Expired, resolve placement", () => {
  beforeEach(() => {
    chainState.current = chain();
    mockWagmiHooks({ connected: true });
  });

  it("detail page offers the action for a PENDING engagement past its deadline", async () => {
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
    expect(await screen.findByRole("button", { name: /Expired, resolve/i })).toBeInTheDocument();
  });

  it("detail page hides the action while the deadline has not passed", async () => {
    chainState.current = chain({ verifyDeadline: new Date(Date.now() + 3_600_000) });
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
    await screen.findByText(/Engagement 50/i);
    expect(screen.queryByRole("button", { name: /Expired, resolve/i })).not.toBeInTheDocument();
  });

  it("detail page hides the action once the engagement is not PENDING", async () => {
    indexerStatus("REJECTED");
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
    await screen.findByText("Rejected", { selector: "dd" });
    expect(screen.queryByRole("button", { name: /Expired, resolve/i })).not.toBeInTheDocument();
  });

  it("list offers the action beside the card, not inside its link", async () => {
    renderWithProviders(<EngagementList />);
    const button = await screen.findByRole("button", { name: /Expired, resolve/i });
    expect(button.closest("a")).toBeNull();
  });

  it("list hides the action for non-PENDING engagements", async () => {
    indexerStatus("APPROVED");
    renderWithProviders(<EngagementList />);
    await screen.findByText("Approved");
    expect(screen.queryByRole("button", { name: /Expired, resolve/i })).not.toBeInTheDocument();
  });
});
