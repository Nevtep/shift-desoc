import { HttpResponse, graphql } from "msw";
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EngagementDetail } from "./engagement-detail";
import { EngagementSubmissionTracker } from "./engagement-submission-tracker";
import type { ChainEngagement } from "../../lib/engagements/chain-state";
import { server } from "../../tests/unit/server";
import { fixtures } from "../../tests/unit/mocks/fixtures";
import { mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";

const h = vi.hoisted(() => ({ chain: { current: null as ChainEngagement | null } }));

vi.mock("../../hooks/useEngagementChainState", () => ({
  useEngagementChainState: (params: { enabled: boolean }) => ({
    chain: params.enabled ? h.chain.current : null,
    isLoading: false,
    isError: false
  }),
  useJurySeedState: () => ({ seedBlock: 100n, currentBlock: 110n, isLoading: false, isError: false, refetch: () => undefined }),
  useAppealChainState: () => ({
    chain: {
      engagementId: 50,
      appellant: "0xabc1230000000000000000000000000000000000",
      status: "PENDING",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      deadline: new Date(0),
      jurors: [],
      approvals: 0,
      rejections: 0,
      resolved: false,
      seedBlock: 100n
    },
    currentBlock: 110n,
    isLoading: false,
    isError: false,
    refetch: async () => undefined
  })
}));

const chain = (over: Partial<ChainEngagement> = {}): ChainEngagement => ({
  valuableActionId: 200,
  participant: fixtures.engagement.participant,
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

function indexer(status: string, jurors: unknown[]) {
  server.use(
    graphql.query("Engagement", () =>
      HttpResponse.json({
        data: { engagement: { ...fixtures.engagement, status }, jurors: { items: jurors }, appeals: { items: [] } }
      })
    )
  );
}

describe("Draw jury placement", () => {
  beforeEach(() => {
    h.chain.current = chain();
    mockWagmiHooks({ connected: true });
  });

  it("detail page offers Draw jury for a PENDING engagement without jurors", async () => {
    indexer("PENDING", []);
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
    expect(await screen.findByRole("button", { name: /^Draw jury$/i })).toBeEnabled();
  });

  it("detail page hides it once jurors are projected", async () => {
    indexer("PENDING", fixtures.engagementJurors);
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
    await screen.findByText(/Engagement 50/i);
    expect(screen.queryByRole("button", { name: /^Draw jury$/i })).not.toBeInTheDocument();
  });

  it("detail page hides it once the engagement is not PENDING", async () => {
    indexer("APPROVED", []);
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
    await screen.findByText("Approved", { selector: "dd" });
    expect(screen.queryByRole("button", { name: /^Draw jury$/i })).not.toBeInTheDocument();
  });

  it("detail page shows Draw appeal panel inside a pending appeal of a rejected engagement", async () => {
    h.chain.current = chain({ status: "REJECTED", resolved: true });
    server.use(
      graphql.query("Engagement", () =>
        HttpResponse.json({
          data: {
            engagement: { ...fixtures.engagement, status: "REJECTED" },
            jurors: { items: fixtures.engagementJurors },
            appeals: {
              items: [
                { id: "84532:3", appealId: 3, appellant: fixtures.engagement.participant, reason: "r", status: "PENDING", submittedAt: "2026-01-01T00:00:00Z", txHash: "0xaa" }
              ]
            }
          }
        })
      )
    );
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
    expect(await screen.findByRole("button", { name: /Draw appeal panel/i })).toBeEnabled();
  });

  it("the submission tracker offers it right after submit", async () => {
    indexer("PENDING", []);
    renderWithProviders(<EngagementSubmissionTracker txHash="0xabc" communityId={84532} engagementId={50} />);
    expect(await screen.findByRole("button", { name: /^Draw jury$/i })).toBeInTheDocument();
  });
});
