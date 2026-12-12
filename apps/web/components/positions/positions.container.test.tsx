import { HttpResponse, http } from "msw";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PositionsContainer } from "./positions.container";
import { POSITION_ADMIN_CONFIG } from "../../hooks/usePositions";
import { getTargetDefinition } from "../../lib/actions/registry";
import { resolveFunctionSelector } from "../../lib/admin/module-call";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { server } from "../../tests/unit/server";
import { renderWithProviders } from "../../tests/unit/utils";

const role = "0x" + Buffer.from("moderator").toString("hex").padEnd(64, "0");

const mockIndexer = (positionsStatus = 200) =>
  server.use(
    http.get(`${apiBaseUrl}/communities/3/positions`, () =>
      positionsStatus === 200
        ? HttpResponse.json({ items: [{ id: "3:9", communityId: 3, positionTokenId: "9", appId: "1", holder: "0x" + "a".repeat(40), roleTypeId: role, status: "assigned", outcome: null, roleTokenId: null, assignedAt: "2026-01-02T00:00:00.000Z", closedAt: null }] })
        : HttpResponse.json({ error: "x" }, { status: positionsStatus })
    ),
    http.get(`${apiBaseUrl}/communities/3/position-types`, () => HttpResponse.json({ items: [{ id: `3:${role}`, communityId: 3, roleTypeId: role, points: 10, active: true }] })),
    http.get(`${apiBaseUrl}/communities/3/position-applications`, () => HttpResponse.json({ items: [] })),
    http.get(`${apiBaseUrl}/communities/3/positions/readiness`, () => HttpResponse.json({}))
  );

describe("PositionsContainer", () => {
  it("renders indexed positions and types", async () => {
    mockIndexer();
    renderWithProviders(<PositionsContainer communityId={3} />);
    expect(await screen.findByTestId("position-9")).toBeInTheDocument();
    expect(screen.getByTestId(`type-${role}`)).toBeInTheDocument();
  });

  it("shows an honest error when the indexer is down", async () => {
    mockIndexer(500);
    renderWithProviders(<PositionsContainer communityId={3} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/indexer could not be read/);
  });
});

describe("position admin wiring", () => {
  it("every admin function has a selector in the compiled PositionManager ABI", () => {
    for (const fn of POSITION_ADMIN_CONFIG.functions) {
      expect(resolveFunctionSelector(POSITION_ADMIN_CONFIG.abi, fn)).toMatch(/^0x[0-9a-f]{8}$/);
    }
  });

  it("the governance target is the PositionManager registry entry", () => {
    expect(getTargetDefinition(POSITION_ADMIN_CONFIG.targetId).label).toBe("PositionManager");
  });
});
