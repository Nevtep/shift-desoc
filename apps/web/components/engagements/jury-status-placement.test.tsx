import { HttpResponse, graphql } from "msw";
import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EngagementDetail } from "./engagement-detail";
import { EngagementSubmissionTracker } from "./engagement-submission-tracker";
import type { ChainEngagement } from "../../lib/engagements/chain-state";
import { server } from "../../tests/unit/server";
import { fixtures } from "../../tests/unit/mocks/fixtures";
import { mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";

const h = vi.hoisted(() => ({ chain: { current: null as ChainEngagement | null }, params: null as unknown }));

vi.mock("../../hooks/useEngagementChainState", () => ({
  useEngagementChainState: (params: { enabled: boolean; waitForJury?: boolean }) => {
    if (params.waitForJury) h.params = params;
    return { chain: params.enabled ? h.chain.current : null, isLoading: false, isError: false };
  },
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
      resolved: false
    },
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
  createdAt: new Date(),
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

const JURY = { name: "Jury" };

describe("where the state of the jury shows", () => {
  beforeEach(() => {
    h.chain.current = chain();
    mockWagmiHooks({ connected: true });
  });

  it("detail page: waiting, with nothing to press", async () => {
    indexer("PENDING", []);
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
    expect(await screen.findByRole("region", JURY)).toHaveTextContent(/Drawing the jury at random/i);
    expect(screen.queryByRole("button", { name: /draw|assign/i })).not.toBeInTheDocument();
  });

  it("detail page: the jurors and the time left once assigned", async () => {
    h.chain.current = chain({ jurors: [fixtures.engagementJurors[0].juror] });
    indexer("PENDING", fixtures.engagementJurors);
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
    const region = await screen.findByRole("region", JURY);
    expect(within(region).getAllByRole("listitem")).toHaveLength(1);
    expect(region).toHaveTextContent(/(59 min|1 h) left to vote/i);
  });

  it("detail page: nothing once approved", async () => {
    indexer("APPROVED", []);
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
    await screen.findByText("Approved", { selector: "dd" });
    expect(screen.queryByRole("region", JURY)).not.toBeInTheDocument();
  });

  it("detail page: a rejection nobody voted on says so and until when it can be appealed", async () => {
    const resolvedAt = new Date(Date.now() - 86_400_000).toISOString();
    server.use(
      graphql.query("Engagement", () =>
        HttpResponse.json({ data: { engagement: { ...fixtures.engagement, status: "REJECTED", resolvedAt }, jurors: { items: [] }, appeals: { items: [] } } })
      )
    );
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
    const region = await screen.findByRole("region", JURY);
    expect(region).toHaveTextContent(/no jury arrived in time/i);
    expect(region).toHaveTextContent(new Date(new Date(resolvedAt).getTime() + 7 * 86_400_000).toLocaleString());
  });

  it("detail page: asks the indexer again until the jurors appear, without reloading", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let calls = 0;
      server.use(
        graphql.query("Engagement", () => {
          calls += 1;
          return HttpResponse.json({
            data: { engagement: { ...fixtures.engagement, status: "PENDING" }, jurors: { items: calls > 1 ? fixtures.engagementJurors : [] }, appeals: { items: [] } }
          });
        })
      );
      renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
      expect(await screen.findByText(/jurors will appear once they are assigned/i)).toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(await screen.findByText(fixtures.engagementJurors[0].juror)).toBeInTheDocument();
      const settled = calls;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(calls).toBe(settled);
    } finally {
      vi.useRealTimers();
    }
  });

  it("inside a pending appeal of a rejected engagement", async () => {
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
    expect(await screen.findByText(/Drawing the jury is taking longer than usual/i)).toBeInTheDocument();
  });

  it("the submission tracker shows it right after submitting, from the contract it was sent to", async () => {
    indexer("PENDING", []);
    renderWithProviders(<EngagementSubmissionTracker txHash="0xabc" communityId={84532} engagementId={50} engagements="0x0000000000000000000000000000000000000009" />);
    expect(await screen.findByRole("region", JURY)).toHaveTextContent(/Drawing the jury at random/i);
    expect(h.params).toMatchObject({ engagements: "0x0000000000000000000000000000000000000009", waitForJury: true });
  });
});
