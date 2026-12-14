import { HttpResponse, http } from "msw";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { VerifierDetailView } from "./verifier-detail";
import { VerifierReputation } from "./verifier-reputation";
import { VerifierRoster } from "./verifier-roster";
import { formatAccuracy, parseVerifierReputation } from "../../lib/verifiers/reputation";
import { server } from "../../tests/unit/server";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { renderWithProviders } from "../../tests/unit/utils";

const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

describe("parseVerifierReputation / formatAccuracy", () => {
  it("reads the documented object and keeps absent fields absent", () => {
    expect(parseVerifierReputation({ votes: 4, matches: 3, missed: 1, accuracyBps: 7500 })).toEqual({
      votes: 4,
      matches: 3,
      missed: 1,
      accuracyBps: 7500
    });
    expect(parseVerifierReputation({ votes: 0, matches: 0, missed: 2, accuracyBps: null })).toEqual({
      votes: 0,
      matches: 0,
      missed: 2,
      accuracyBps: null
    });
  });
  it("is null (absent, never zeros) for a missing or malformed object", () => {
    expect(parseVerifierReputation(undefined)).toBeNull();
    expect(parseVerifierReputation(null)).toBeNull();
    expect(parseVerifierReputation({ votes: "x" })).toBeNull();
    expect(parseVerifierReputation({ matches: 2 })).toBeNull();
  });
  it("formats basis points as a percentage", () => {
    expect(formatAccuracy(7500)).toBe("75%");
    expect(formatAccuracy(6667)).toBe("66.67%");
    expect(formatAccuracy(null)).toBe("—");
  });
});

describe("VerifierReputation", () => {
  it("shows votes cast, matches with the final outcome and accuracy as text, plus the not-a-reward note", () => {
    renderWithProviders(<VerifierReputation reputation={{ votes: 4, matches: 3, missed: 1, accuracyBps: 7500 }} />);
    const region = screen.getByRole("region", { name: /verifier reputation/i });
    expect(within(region).getByText("Votes cast")).toBeInTheDocument();
    expect(within(region).getByText("4")).toBeInTheDocument();
    expect(within(region).getByText("3 of 4 votes matched the final outcome")).toBeInTheDocument();
    expect(within(region).getByText("75%")).toBeInTheDocument();
    expect(within(region).getByText("Missed")).toBeInTheDocument();
    expect(within(region).getByText(/vote accuracy against the final outcome, not a reward/i)).toBeInTheDocument();
  });

  it("says No resolved votes yet when votes = 0 and still reports misses", () => {
    renderWithProviders(<VerifierReputation reputation={{ votes: 0, matches: 0, missed: 2, accuracyBps: null }} />);
    expect(screen.getByText("No resolved votes yet")).toBeInTheDocument();
    expect(screen.queryByText("0%")).not.toBeInTheDocument();
  });

  it("states that reputation is unavailable instead of showing zeros when the field is absent", () => {
    renderWithProviders(<VerifierReputation reputation={undefined} />);
    expect(screen.getByText(/not available from the indexer/i)).toBeInTheDocument();
    expect(screen.queryByText("Votes cast")).not.toBeInTheDocument();
  });
});

describe("VerifierDetailView reputation", () => {
  const detail = (extra: object) => ({
    communityId: 3,
    verifier: A,
    item: null,
    history: [],
    ...extra
  });
  const serve = (body: object) =>
    server.use(http.get(`${apiBaseUrl}/communities/3/verifiers/${A}`, () => HttpResponse.json(body)));

  it("renders the reputation block from the detail response", async () => {
    serve(detail({ reputation: { votes: 2, matches: 1, missed: 0, accuracyBps: 5000 } }));
    renderWithProviders(<VerifierDetailView communityId={3} address={A} />);
    expect(await screen.findByText("1 of 2 votes matched the final outcome")).toBeInTheDocument();
    expect(screen.getByText("50%")).toBeInTheDocument();
  });

  it("shows the unavailable state when the indexer response has no reputation", async () => {
    serve(detail({}));
    renderWithProviders(<VerifierDetailView communityId={3} address={A} />);
    expect(await screen.findByText(/not available from the indexer/i)).toBeInTheDocument();
  });
});

describe("VerifierRoster accuracy column", () => {
  const row = (verifier: string, reputation?: object | null) => ({
    verifier,
    power: "10",
    shareBps: 5000,
    status: "ACTIVE",
    banReasonCid: null,
    lastEventName: "VerifierGranted",
    lastEventTxHash: "0xtx",
    lastEventBlock: "10",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...(reputation === undefined ? {} : { reputation })
  });
  const serve = (items: object[]) => {
    server.use(
      http.get(`${apiBaseUrl}/communities/3/verifiers`, () =>
        HttpResponse.json({ communityId: 3, summary: { verifiers: items.length, eligibleVerifiers: items.length, bannedVerifiers: 0, totalPower: "20" }, items })
      ),
      http.get(`${apiBaseUrl}/communities/3/verifiers/readiness`, () => HttpResponse.json({ status: "healthy", blockLag: "0" }))
    );
  };

  it("adds an Accuracy column with a text value and the votes behind it", async () => {
    serve([row(A, { votes: 4, matches: 3, missed: 0, accuracyBps: 7500 }), row(B, { votes: 0, matches: 0, missed: 1, accuracyBps: null })]);
    renderWithProviders(<VerifierRoster communityId={3} requiredVerifiers={null} />);
    expect(await screen.findByRole("columnheader", { name: "Accuracy" })).toBeInTheDocument();
    expect(screen.getByText("75% (3/4)")).toBeInTheDocument();
    expect(screen.getByText("No resolved votes yet")).toBeInTheDocument();
  });

  it("shows a dash for a verifier without reputation while others have it, never a zero", async () => {
    serve([row(A, { votes: 2, matches: 2, missed: 0, accuracyBps: 10000 }), row(B)]);
    renderWithProviders(<VerifierRoster communityId={3} requiredVerifiers={null} />);
    expect(await screen.findByText("100% (2/2)")).toBeInTheDocument();
    expect(screen.queryByText("0%")).not.toBeInTheDocument();
  });

  it("omits the column when no row carries reputation (indexer without SHI-302)", async () => {
    serve([row(A), row(B)]);
    renderWithProviders(<VerifierRoster communityId={3} requiredVerifiers={null} />);
    await screen.findAllByText("Active");
    expect(screen.queryByRole("columnheader", { name: "Accuracy" })).not.toBeInTheDocument();
  });
});
