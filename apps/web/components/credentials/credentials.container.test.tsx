import { HttpResponse, http } from "msw";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CredentialsContainer } from "./credentials.container";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { server } from "../../tests/unit/server";
import { renderWithProviders } from "../../tests/unit/utils";

describe("CredentialsContainer", () => {
  it("renders indexed courses and credentials", async () => {
    const course = "0x" + Buffer.from("solidity-101").toString("hex").padEnd(64, "0");
    server.use(
      http.get(`${apiBaseUrl}/communities/3/credentials`, () =>
        HttpResponse.json({
          items: [{ id: "3:9", communityId: 3, tokenId: "9", appId: "1", courseId: course, holder: "0x" + "a".repeat(40), status: "issued", issuedAt: "2026-01-02T00:00:00.000Z", issuedTxHash: "0x1", revokedAt: null, revokedTxHash: null, revocationReason: null }]
        })
      ),
      http.get(`${apiBaseUrl}/communities/3/credential-courses`, () =>
        HttpResponse.json({ items: [{ id: `3:${course}`, communityId: 3, courseId: course, verifier: "0x" + "b".repeat(40), active: true }] })
      ),
      http.get(`${apiBaseUrl}/communities/3/credentials/readiness`, () => HttpResponse.json({}))
    );
    renderWithProviders(<CredentialsContainer communityId={3} />);
    expect(await screen.findByTestId("credential-9")).toBeInTheDocument();
    expect(screen.getByTestId(`course-${course}`)).toBeInTheDocument();
  });

  it("shows an honest error when the indexer is down", async () => {
    server.use(
      http.get(`${apiBaseUrl}/communities/3/credentials`, () => HttpResponse.json({ error: "x" }, { status: 500 })),
      http.get(`${apiBaseUrl}/communities/3/credential-courses`, () => HttpResponse.json({ items: [] })),
      http.get(`${apiBaseUrl}/communities/3/credentials/readiness`, () => HttpResponse.json({}))
    );
    renderWithProviders(<CredentialsContainer communityId={3} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/indexer could not be read/);
  });
});
