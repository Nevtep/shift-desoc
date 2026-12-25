import { HttpResponse, http } from "msw";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { WalletSbtSummary } from "./wallet-sbt-summary";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { server } from "../../tests/unit/server";
import { renderWithProviders } from "../../tests/unit/utils";

const W = "0x" + "a".repeat(40);
const counts = (over: Record<string, number> = {}) => ({ WORK: 0, ROLE: 0, CREDENTIAL: 0, POSITION: 0, INVESTMENT: 0, ...over });
const payload = {
  address: W,
  communities: [
    { communityId: 3, counts: counts({ WORK: 2, POSITION: 1 }), totalPoints: 50 },
    { communityId: 9, counts: counts({ CREDENTIAL: 1 }), totalPoints: 0 },
  ],
  items: [],
};

describe("WalletSbtSummary", () => {
  it("summarises SBTs and points per community with a link to the community profile", async () => {
    server.use(http.get(`${apiBaseUrl}/wallets/${W}/sbts`, () => HttpResponse.json(payload)));
    renderWithProviders(<WalletSbtSummary address={W} />);
    const row = await screen.findByTestId("wallet-sbt-community-3");
    expect(within(row).getByText(/Work 2/)).toBeInTheDocument();
    expect(within(row).getByText(/Position 1/)).toBeInTheDocument();
    expect(within(row).getByText(/Points 50/)).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Open SBT profile" })).toHaveAttribute("href", `/communities/3/members/${W}`);
    expect(screen.getByTestId("wallet-sbt-community-9")).toBeInTheDocument();
  });

  it("says plainly when the wallet holds no SBTs", async () => {
    server.use(http.get(`${apiBaseUrl}/wallets/${W}/sbts`, () => HttpResponse.json({ address: W, communities: [], items: [] })));
    renderWithProviders(<WalletSbtSummary address={W} />);
    expect(await screen.findByText("No SBTs indexed for this wallet yet.")).toBeInTheDocument();
  });

  it("shows an honest error when the indexer fails", async () => {
    server.use(http.get(`${apiBaseUrl}/wallets/${W}/sbts`, () => HttpResponse.json({ error: "x" }, { status: 500 })));
    renderWithProviders(<WalletSbtSummary address={W} />);
    expect(await screen.findByText(/indexer could not be read/)).toBeInTheDocument();
  });
});
