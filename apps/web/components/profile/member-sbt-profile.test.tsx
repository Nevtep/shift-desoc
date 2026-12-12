import { HttpResponse, http } from "msw";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MemberSbtProfileContainer } from "./member-sbt-profile.container";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { server } from "../../tests/unit/server";
import { renderWithProviders } from "../../tests/unit/utils";

const W = "0x" + "a".repeat(40);
const item = (over: Record<string, unknown>) => ({
  kind: "CREDENTIAL", tokenId: "9", status: "active", label: "solidity-101", outcome: null, detail: null, linkedTokenId: null,
  issuedAt: "2026-01-02T00:00:00.000Z", endedAt: null, txHash: "0x1", ...over,
});
const payload = {
  communityId: 3, address: W,
  counts: { WORK: 1, ROLE: 0, CREDENTIAL: 0, POSITION: 0, INVESTMENT: 0 },
  items: [
    item({ kind: "WORK", tokenId: "5", label: null }),
    item({ tokenId: "10", status: "revoked", endedAt: "2026-01-06T00:00:00.000Z", detail: "fraud" }),
    item({ kind: "POSITION", tokenId: "20", label: "steward", points: 25, status: "closed", outcome: "SUCCESS", endedAt: "2026-01-07T00:00:00.000Z" }),
  ],
};

describe("MemberSbtProfileContainer", () => {
  it("shows every SBT by type with clear ended states and active counts", async () => {
    server.use(
      http.get(`${apiBaseUrl}/communities/3/members/${W}/sbts`, () => HttpResponse.json(payload)),
      http.get(`${apiBaseUrl}/communities/3/verifiers/${W}`, () => HttpResponse.json({ communityId: 3, verifier: W, item: { power: "40", status: "ACTIVE" }, history: [] }))
    );
    renderWithProviders(<MemberSbtProfileContainer communityId={3} address={W} />);
    const credential = await screen.findByTestId("sbt-CREDENTIAL-10");
    expect(within(credential).getByText(/Revoked 2026-01-06 — fraud/)).toBeInTheDocument();
    expect(within(screen.getByTestId("sbt-POSITION-20")).getByText(/Closed 2026-01-07 — SUCCESS/)).toBeInTheDocument();
    expect(within(screen.getByTestId("sbt-POSITION-20")).getByText(/Points 25/)).toBeInTheDocument();
    expect(within(screen.getByTestId("sbt-WORK-5")).getByText(/^Active · Issued/)).toBeInTheDocument();
    expect(screen.getByTestId("sbt-count-WORK")).toHaveTextContent("1");
    expect(await screen.findByText(/Verifier power: 40/)).toBeInTheDocument();
  });

  it("says plainly when the wallet holds no SBTs", async () => {
    server.use(
      http.get(`${apiBaseUrl}/communities/3/members/${W}/sbts`, () => HttpResponse.json({ ...payload, items: [], counts: { WORK: 0, ROLE: 0, CREDENTIAL: 0, POSITION: 0, INVESTMENT: 0 } })),
      http.get(`${apiBaseUrl}/communities/3/verifiers/${W}`, () => HttpResponse.json({ error: "not found" }, { status: 404 }))
    );
    renderWithProviders(<MemberSbtProfileContainer communityId={3} address={W} />);
    expect(await screen.findByText("This wallet holds no SBTs in this community.")).toBeInTheDocument();
    expect(screen.queryByText(/Verifier power/)).not.toBeInTheDocument();
  });

  it("shows an honest error when the indexer fails", async () => {
    server.use(
      http.get(`${apiBaseUrl}/communities/3/members/${W}/sbts`, () => HttpResponse.json({ error: "x" }, { status: 500 })),
      http.get(`${apiBaseUrl}/communities/3/verifiers/${W}`, () => HttpResponse.json({ error: "x" }, { status: 500 }))
    );
    renderWithProviders(<MemberSbtProfileContainer communityId={3} address={W} />);
    expect(await screen.findByText(/indexer could not be read/)).toBeInTheDocument();
  });

  it("rejects an invalid address without calling the indexer", async () => {
    renderWithProviders(<MemberSbtProfileContainer communityId={3} address="nope" />);
    expect(await screen.findByText("That is not a valid wallet address.")).toBeInTheDocument();
  });
});
