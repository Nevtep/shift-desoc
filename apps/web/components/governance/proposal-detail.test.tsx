import { HttpResponse, graphql, http } from "msw";
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProposalDetail } from "./proposal-detail";
import { server } from "../../tests/unit/server";
import { mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";

vi.mock("./quorum-rule", () => ({
  QuorumRule: (props: { proposalId?: bigint | null; multiChoice?: boolean | null }) => (
    <p data-testid="quorum-probe">{`${String(props.proposalId)}:${String(props.multiChoice)}`}</p>
  )
}));

vi.mock("./voting-schedule", () => ({
  VotingSchedule: (props: { communityId: number; proposalId: bigint | null }) => (
    <p data-testid="schedule-probe">{`${props.communityId}:${String(props.proposalId)}`}</p>
  )
}));

const schedule = vi.hoisted(() => ({ value: null as null | { opens: Date; closes: Date; pending: boolean } }));
vi.mock("../../hooks/useProposalSchedule", () => ({ useProposalSchedule: () => schedule.value }));

const PROPOSAL_ID = "100";

describe("ProposalDetail", () => {
  beforeEach(() => {
    // SHI-248 S8: the treasury summary lookup behind the decoded actions; "no treasury" must degrade to nothing.
    server.use(http.get("http://localhost:4000/communities/:id/treasury", () => new HttpResponse(null, { status: 404 })));
  });

  it("renders metadata, description, and votes", async () => {
    mockWagmiHooks({ connected: true });
    renderWithProviders(<ProposalDetail proposalId={PROPOSAL_ID} />);

    expect(await screen.findByText(/Execution readiness/i)).toBeInTheDocument();
    expect(await screen.findByText(/Who submitted this/i)).toBeInTheDocument();
    expect(screen.getAllByText(/^Community$/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Cast vote/i)).toBeInTheDocument();
    expect(screen.getByText(/Option A/i)).toBeInTheDocument();
    expect(await screen.findByText(/Proposal description content/i)).toBeInTheDocument();
  });

  it("shows the weight of a vote in whole membership tokens", async () => {
    mockWagmiHooks({ connected: true });
    renderWithProviders(<ProposalDetail proposalId={PROPOSAL_ID} />);

    expect(await screen.findByText("6000.5")).toBeInTheDocument();
    expect(screen.getByText("4000")).toBeInTheDocument();
  });

  it("asks for the quorum of this proposal and its voting mode", async () => {
    mockWagmiHooks({ connected: true });
    renderWithProviders(<ProposalDetail proposalId={PROPOSAL_ID} />);

    expect((await screen.findByTestId("quorum-probe")).textContent).toMatch(/^100:(true|null)$/);
  });

  it("shows the voting dates of this proposal", async () => {
    mockWagmiHooks({ connected: true });
    renderWithProviders(<ProposalDetail proposalId={PROPOSAL_ID} />);

    expect((await screen.findByTestId("schedule-probe")).textContent).toBe("1:100");
  });

  it("says the vote is pending until it opens, although the indexer already says active", async () => {
    mockWagmiHooks({ connected: true });
    schedule.value = { opens: new Date(), closes: new Date(), pending: true };
    try {
      renderWithProviders(<ProposalDetail proposalId={PROPOSAL_ID} />);
      expect((await screen.findAllByText("Pending")).length).toBeGreaterThan(0);
      expect(screen.queryByText("Active")).toBeNull();
    } finally {
      schedule.value = null;
    }
  });

  it("gates vote when disconnected", async () => {
    mockWagmiHooks({ connected: false });
    renderWithProviders(<ProposalDetail proposalId={PROPOSAL_ID} />);

    const submit = await screen.findByRole("button", { name: /Submit vote/i });
    expect(submit).toBeDisabled();
    expect(screen.getByText(/Connect a wallet to vote/i)).toBeInTheDocument();
  });

  it("shows error state on failure", async () => {
    server.use(graphql.query("Proposal", () => HttpResponse.json({ errors: [{ message: "fail" }] })));
    renderWithProviders(<ProposalDetail proposalId="does-not-exist" />);

    expect(await screen.findByText(/Failed to load proposal/i)).toBeInTheDocument();
  });

  it("does not render decoded treasury actions for a non-treasury proposal", async () => {
    mockWagmiHooks({ connected: true });
    renderWithProviders(<ProposalDetail proposalId={PROPOSAL_ID} />);

    expect(await screen.findByText(/Execution readiness/i)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /treasury actions|acciones de tesorer/i })).not.toBeInTheDocument();
  });
});
