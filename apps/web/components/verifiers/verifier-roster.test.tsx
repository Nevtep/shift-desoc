import { HttpResponse, http } from "msw";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { VerifierRoster } from "./verifier-roster";
import { VerifierDetailView } from "./verifier-detail";
import { requiredVerifiersFromPanelSizes, formatShare } from "../../lib/verifiers/roster";
import { server } from "../../tests/unit/server";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { renderWithProviders } from "../../tests/unit/utils";

const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const C = "0xcccccccccccccccccccccccccccccccccccccccc";

const item = (verifier: string, power: string, status: string, shareBps: number, banReasonCid: string | null = null) => ({
  verifier, power, shareBps, status, banReasonCid,
  lastEventName: "VerifierGranted", lastEventTxHash: "0xtx", lastEventBlock: "10", updatedAt: "2026-01-01T00:00:00.000Z"
});

function roster(body: unknown, status = 200) {
  server.use(http.get(`${apiBaseUrl}/communities/3/verifiers`, () => HttpResponse.json(body as object, { status })));
}
function readiness(body: Record<string, unknown>) {
  server.use(http.get(`${apiBaseUrl}/communities/3/verifiers/readiness`, () => HttpResponse.json(body)));
}

describe("verifier helpers", () => {
  it("required verifiers is the largest panel size of the active actions", () => {
    expect(requiredVerifiersFromPanelSizes([3, 5, 1])).toBe(5);
    expect(requiredVerifiersFromPanelSizes([])).toBeNull();
    expect(requiredVerifiersFromPanelSizes([0])).toBeNull();
  });
  it("formats shares", () => {
    expect(formatShare(7500)).toBe("75%");
    expect(formatShare(3333)).toBe("33.33%");
  });
});

describe("VerifierRoster", () => {
  it("renders the summary strip and one row per verifier with a status chip", async () => {
    roster({
      communityId: 3,
      summary: { verifiers: 3, eligibleVerifiers: 2, bannedVerifiers: 1, totalPower: "400" },
      items: [item(A, "300", "ACTIVE", 7500), item(B, "100", "ACTIVE", 2500), item(C, "0", "BANNED", 0, "bafyban")]
    });
    readiness({ status: "healthy", blockLag: "1" });
    renderWithProviders(<VerifierRoster communityId={3} requiredVerifiers={2} />);

    expect(await screen.findByText("75%")).toBeInTheDocument();
    expect(screen.getAllByText("Active")).toHaveLength(2);
    expect(screen.getByText("Banned", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("400")).toBeInTheDocument();
    expect(screen.queryByText(/InsufficientVerifiers/)).not.toBeInTheDocument();
  });

  it("explains the empty state with the panel-size requirement", async () => {
    roster({ communityId: 3, summary: { verifiers: 0, eligibleVerifiers: 0, bannedVerifiers: 0, totalPower: "0" }, items: [] });
    readiness({ status: "healthy", blockLag: "0" });
    renderWithProviders(<VerifierRoster communityId={3} requiredVerifiers={3} />);
    expect(
      await screen.findByText("No verifiers yet. Engagements cannot be submitted until at least 3 verifiers are eligible.")
    ).toBeInTheDocument();
  });

  it("warns when eligible verifiers are fewer than the required panel", async () => {
    roster({
      communityId: 3,
      summary: { verifiers: 1, eligibleVerifiers: 1, bannedVerifiers: 0, totalPower: "10" },
      items: [item(A, "10", "ACTIVE", 10000)]
    });
    readiness({ status: "healthy", blockLag: "0" });
    renderWithProviders(<VerifierRoster communityId={3} requiredVerifiers={3} />);
    expect(await screen.findByText(/1 verifiers are eligible and active actions ask for panels of up to 3/)).toBeInTheDocument();
  });

  it("shows the lagging readiness banner", async () => {
    roster({ communityId: 3, summary: { verifiers: 0, eligibleVerifiers: 0, bannedVerifiers: 0, totalPower: "0" }, items: [] });
    readiness({ status: "lagging", blockLag: "300" });
    renderWithProviders(<VerifierRoster communityId={3} requiredVerifiers={null} />);
    expect(await screen.findByText(/Indexer readiness: lagging \(300 blocks behind\)/)).toBeInTheDocument();
  });

  it("shows an error with retry when the roster endpoint fails", async () => {
    roster({}, 500);
    readiness({ status: "unavailable" });
    renderWithProviders(<VerifierRoster communityId={3} requiredVerifiers={null} />);
    expect(await screen.findByText("Failed to load the verifier roster.")).toBeInTheDocument();
  });
});

describe("VerifierDetailView", () => {
  it("lists the history with reason and transaction", async () => {
    server.use(
      http.get(`${apiBaseUrl}/communities/3/verifiers/${A}`, () =>
        HttpResponse.json({
          communityId: 3,
          verifier: A,
          item: item(A, "100", "ACTIVE", 10000),
          history: [
            { id: "1", kind: "BANNED", amount: null, oldPower: null, newPower: null, reasonCid: "bafyban", txHash: "0xdead", blockNumber: "12", occurredAt: "2026-01-02T00:00:00.000Z" },
            { id: "2", kind: "GRANTED", amount: "100", oldPower: null, newPower: null, reasonCid: "bafygrant", txHash: "0xbeef", blockNumber: "10", occurredAt: "2026-01-01T00:00:00.000Z" }
          ]
        })
      )
    );
    renderWithProviders(<VerifierDetailView communityId={3} address={A} />);
    expect(await screen.findByText("Power granted")).toBeInTheDocument();
    expect(screen.getByText("Banned", { selector: "td" })).toBeInTheDocument();
    expect(screen.getByText("bafygrant")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /0xbeef/ })).toHaveAttribute("href", expect.stringContaining("/tx/0xbeef"));
  });

  it("shows a not found message for an unknown verifier", async () => {
    server.use(http.get(`${apiBaseUrl}/communities/3/verifiers/${B}`, () => HttpResponse.json({ error: "not found" }, { status: 404 })));
    renderWithProviders(<VerifierDetailView communityId={3} address={B} />);
    expect(await screen.findByText("The indexer has no events for this verifier.")).toBeInTheDocument();
  });
});
