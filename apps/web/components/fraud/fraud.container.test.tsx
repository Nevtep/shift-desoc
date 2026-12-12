import { HttpResponse, http } from "msw";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CommunityFraudReports } from "./community-fraud-reports";
import { EngagementJuryContainer } from "./engagement-jury.container";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { server } from "../../tests/unit/server";
import { renderWithProviders } from "../../tests/unit/utils";

const A = "0x" + "a".repeat(40);
const report = { id: "0x1:0", engagementId: 7, evidenceCid: "bafyEvidence", reportedAtBlock: "130", txHash: "0xrep", reportedAt: "2026-01-03T00:00:00.000Z", resolved: true, offenders: [{ address: A, status: "BANNED" }] };

describe("fraud containers", () => {
  it("renders the engagement jury selection and its fraud reports from the indexer", async () => {
    server.use(
      http.get(`${apiBaseUrl}/communities/3/engagements/7/jury`, () =>
        HttpResponse.json({ selection: { seed: "42", weighted: true, jurorCount: 1, totalPower: "100", selectedAtBlock: "123", selectedTxHash: "0x1", selectedAt: "2026-01-02T00:00:00.000Z" }, jurors: [{ id: "1", juror: A, weight: "100", decision: null, decidedAt: null }] })
      ),
      http.get(`${apiBaseUrl}/communities/3/fraud-reports`, () => HttpResponse.json({ items: [report] }))
    );
    renderWithProviders(<EngagementJuryContainer communityId={3} engagementId={7} />);
    expect(await screen.findByText(/Block 123/)).toBeInTheDocument();
    expect(screen.getByTestId("fraud-report-0x1:0")).toBeInTheDocument();
  });

  it("shows an honest error when the indexer is down", async () => {
    server.use(
      http.get(`${apiBaseUrl}/communities/3/engagements/7/jury`, () => HttpResponse.json({ error: "x" }, { status: 500 })),
      http.get(`${apiBaseUrl}/communities/3/fraud-reports`, () => HttpResponse.json({ items: [] }))
    );
    renderWithProviders(<EngagementJuryContainer communityId={3} engagementId={7} />);
    expect(await screen.findByRole("status")).toHaveTextContent(/indexer could not be read/);
  });

  it("lists community fraud reports with their engagement", async () => {
    server.use(http.get(`${apiBaseUrl}/communities/3/fraud-reports`, () => HttpResponse.json({ items: [report] })));
    renderWithProviders(<CommunityFraudReports communityId={3} />);
    expect(await screen.findByText(/Engagement #7/)).toBeInTheDocument();
  });
});
