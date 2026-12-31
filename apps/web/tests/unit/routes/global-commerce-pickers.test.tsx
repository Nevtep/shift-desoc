import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HttpResponse, graphql } from "msw";

vi.mock("next/headers", () => ({ cookies: vi.fn(() => ({ get: () => undefined })) }));

import HousingPage from "../../../app/housing/page";
import MarketplacePage from "../../../app/marketplace/page";
import { fixtures } from "../mocks/fixtures";
import { server } from "../server";
import { renderWithProviders } from "../utils";

function twoCommunities() {
  server.use(
    graphql.query("Communities", () =>
      HttpResponse.json({
        data: {
          communities: {
            nodes: [fixtures.community, { ...fixtures.community, id: "2", name: "Beta" }],
            pageInfo: { endCursor: null, hasNextPage: false }
          }
        }
      })
    )
  );
}

describe("global marketplace and housing community pickers", () => {
  it("marketplace links each community to its scoped marketplace", async () => {
    twoCommunities();
    renderWithProviders(await MarketplacePage());
    const links = await screen.findAllByRole("link", { name: /open marketplace|abrir marketplace/i });
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/communities/1/commerce/marketplace",
      "/communities/2/commerce/marketplace"
    ]);
  });

  it("housing links each community to its scoped housing", async () => {
    twoCommunities();
    renderWithProviders(await HousingPage());
    const links = await screen.findAllByRole("link", { name: /open housing|abrir vivienda/i });
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/communities/1/commerce/housing",
      "/communities/2/commerce/housing"
    ]);
  });

  it("does not render coming-soon or placeholder copy", async () => {
    twoCommunities();
    renderWithProviders(await MarketplacePage());
    expect(screen.queryByText(/coming soon|próximamente|placeholder/i)).not.toBeInTheDocument();
  });
});
