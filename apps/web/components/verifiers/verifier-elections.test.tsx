import { HttpResponse, http } from "msw";
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { VerifierElectionsContainer } from "./verifier-elections.container";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { server } from "../../tests/unit/server";
import { renderWithProviders } from "../../tests/unit/utils";

const update = { id: "a", verifierCount: "5", totalPower: "500", reasonCid: "bafyReason", txHash: "0x1", blockNumber: "10", occurredAt: "2026-01-01T00:00:00.000Z", current: true, countDelta: 2 };

beforeEach(() => {
  server.use(http.get(`${apiBaseUrl}/communities/3/elections`, () => HttpResponse.json({ communityId: 3, items: [] })));
});

describe("VerifierElectionsContainer", () => {
  it("lists set updates and the election lifecycle actions", async () => {
    server.use(http.get(`${apiBaseUrl}/communities/3/verifier-set-updates`, () => HttpResponse.json({ communityId: 3, items: [update] })));
    renderWithProviders(<VerifierElectionsContainer communityId={3} />);
    expect(await screen.findByText(/5 verifiers · total power 500 · \+2 vs previous set/)).toBeInTheDocument();
    expect(screen.getByText(/opened, voted and finalized on chain/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Open an election" })).toBeInTheDocument();
    expect(screen.getByText(/Current set/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Manage verifiers" })).toHaveAttribute("href", "/communities/3/verifiers");
  });

  it("shows an empty state when the set was never updated", async () => {
    server.use(http.get(`${apiBaseUrl}/communities/3/verifier-set-updates`, () => HttpResponse.json({ communityId: 3, items: [] })));
    renderWithProviders(<VerifierElectionsContainer communityId={3} />);
    expect(await screen.findByText("The verifier set has not been updated yet.")).toBeInTheDocument();
  });

  it("shows an honest error when the indexer fails", async () => {
    server.use(http.get(`${apiBaseUrl}/communities/3/verifier-set-updates`, () => HttpResponse.json({ error: "x" }, { status: 500 })));
    renderWithProviders(<VerifierElectionsContainer communityId={3} />);
    expect(await screen.findByText(/indexer could not be read/)).toBeInTheDocument();
  });
});
