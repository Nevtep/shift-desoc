import { HttpResponse, http } from "msw";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { PublicProfile } from "./public-profile";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { server } from "../../tests/unit/server";
import { renderWithProviders } from "../../tests/unit/utils";

const W = "0x" + "a".repeat(40);

const counts = (over: Record<string, number> = {}) => ({ WORK: 0, ROLE: 0, CREDENTIAL: 0, POSITION: 0, INVESTMENT: 0, ...over });

const reputation = {
  address: W,
  communities: [
    {
      communityId: 3,
      communityName: "Alpha Co-op",
      counts: counts({ WORK: 2, POSITION: 1 }),
      reputationPoints: 50,
      verifier: { votes: 4, matches: 3, missed: 1, accuracyBps: 7500 },
      firstSeenAt: "2026-01-02T00:00:00.000Z"
    },
    {
      communityId: 9,
      communityName: null,
      counts: counts({ CREDENTIAL: 1 }),
      reputationPoints: null,
      verifier: { votes: 0, matches: 0, missed: 0, accuracyBps: null },
      firstSeenAt: null
    },
    { communityId: 11, communityName: "Verifier only", counts: counts(), reputationPoints: null, verifier: null, firstSeenAt: null }
  ]
};

const sbts = {
  address: W,
  communities: [],
  items: [
    { communityId: 3, kind: "WORK", tokenId: "7", status: "active", label: null, outcome: null, detail: null, linkedTokenId: null, issuedAt: "2026-01-02T00:00:00.000Z", endedAt: null, txHash: "0xmint7" },
    { communityId: 3, kind: "POSITION", tokenId: "8", status: "revoked", label: null, outcome: null, detail: null, linkedTokenId: null, issuedAt: "2026-01-03T00:00:00.000Z", endedAt: "2026-01-04T00:00:00.000Z", txHash: null }
  ]
};

function serve(rep: unknown, sbtBody: unknown = sbts, repStatus = 200, sbtStatus = 200) {
  server.use(
    http.get(`${apiBaseUrl}/wallets/${W}/reputation`, () => HttpResponse.json(rep as object, { status: repStatus })),
    http.get(`${apiBaseUrl}/wallets/${W}/sbts`, () => HttpResponse.json(sbtBody as object, { status: sbtStatus }))
  );
}

describe("PublicProfile", () => {
  it("renders the header with the shortened address, a copy button and an explorer link, without a wallet", async () => {
    serve(reputation);
    renderWithProviders(<PublicProfile address={W} />);
    expect(await screen.findByText("0xaaaaaa...aaaaaa")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy address" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View on block explorer" })).toHaveAttribute("href", expect.stringContaining(W));
  });

  it("copies the full address", async () => {
    serve(reputation);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderWithProviders(<PublicProfile address={W} />);
    await userEvent.click(await screen.findByRole("button", { name: "Copy address" }));
    expect(writeText).toHaveBeenCalledWith(W);
    expect(await screen.findByRole("button", { name: "Address copied" })).toBeInTheDocument();
  });

  it("shows one card per community with name link, SBT counts, WORK reputation and verifier accuracy", async () => {
    serve(reputation);
    renderWithProviders(<PublicProfile address={W} />);
    const alpha = await screen.findByRole("region", { name: "Alpha Co-op" });
    expect(within(alpha).getByRole("link", { name: "Alpha Co-op" })).toHaveAttribute("href", "/communities/3");
    expect(within(alpha).getByText(/Work 2/)).toBeInTheDocument();
    expect(within(alpha).getByText(/Position 1/)).toBeInTheDocument();
    expect(within(alpha).getByText("50 points")).toBeInTheDocument();
    expect(within(alpha).getByText("3 of 4 votes matched the final outcome")).toBeInTheDocument();
    expect(within(alpha).getByText("75%")).toBeInTheDocument();
  });

  it("uses a fallback name, 'not available yet' for null WORK points and says no resolved votes yet", async () => {
    serve(reputation);
    renderWithProviders(<PublicProfile address={W} />);
    const second = await screen.findByRole("region", { name: "Community #9" });
    expect(within(second).getByText("Not available yet")).toBeInTheDocument();
    expect(within(second).getByText("No resolved votes yet")).toBeInTheDocument();
    expect(within(second).queryByText("0 points")).not.toBeInTheDocument();
  });

  it("states there is no verifier activity when the verifier object is null, and no SBTs when counts are empty", async () => {
    serve(reputation);
    renderWithProviders(<PublicProfile address={W} />);
    const third = await screen.findByRole("region", { name: "Verifier only" });
    expect(within(third).getByText("No verifier activity in this community")).toBeInTheDocument();
    expect(within(third).getByText("No SBTs")).toBeInTheDocument();
  });

  it("links each SBT to its mint transaction and says plainly when none is indexed", async () => {
    serve(reputation);
    renderWithProviders(<PublicProfile address={W} />);
    const alpha = await screen.findByRole("region", { name: "Alpha Co-op" });
    const link = await within(alpha).findByRole("link", { name: "Mint transaction" });
    expect(link).toHaveAttribute("href", "https://sepolia.basescan.org/tx/0xmint7");
    expect(within(alpha).getByText("No mint transaction indexed")).toBeInTheDocument();
    expect(within(alpha).getByText(/Revoked/)).toBeInTheDocument();
  });

  it("keeps the reputation cards and flags the SBT list when only /sbts fails", async () => {
    serve(reputation, { error: "x" }, 200, 500);
    renderWithProviders(<PublicProfile address={W} />);
    const alpha = await screen.findByRole("region", { name: "Alpha Co-op" });
    expect(await within(alpha).findByText("The SBT list could not be read from the indexer.")).toBeInTheDocument();
  });

  it("shows the empty state for a wallet with no activity (never a 404 page)", async () => {
    serve({ address: W, communities: [] }, { address: W, communities: [], items: [] });
    renderWithProviders(<PublicProfile address={W} />);
    expect(await screen.findByText("No activity indexed for this wallet yet.")).toBeInTheDocument();
  });

  it("shows 'unavailable' and no fabricated zeros when the indexer is down", async () => {
    serve({ error: "boom" }, {}, 500, 500);
    renderWithProviders(<PublicProfile address={W} />);
    expect(await screen.findByText(/Unavailable: the indexer could not be read/i)).toBeInTheDocument();
    expect(screen.queryByText(/0 points/)).not.toBeInTheDocument();
    expect(screen.queryByText(/votes matched/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("treats a malformed 200 body as unavailable, never as empty", async () => {
    serve({ nonsense: true });
    renderWithProviders(<PublicProfile address={W} />);
    expect(await screen.findByText(/Unavailable: the indexer could not be read/i)).toBeInTheDocument();
  });

  it("rejects an invalid address without calling the indexer", () => {
    renderWithProviders(<PublicProfile address="0x123" />);
    expect(screen.getByRole("alert")).toHaveTextContent("That is not a valid wallet address.");
  });

  it("ends with the public-data sentence", async () => {
    serve(reputation);
    renderWithProviders(<PublicProfile address={W} />);
    expect(
      await screen.findByText("Everything on this page is public on-chain data aggregated by the Shift indexer.")
    ).toBeInTheDocument();
  });
});
