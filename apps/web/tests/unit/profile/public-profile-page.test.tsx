import { HttpResponse, http } from "msw";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../lib/server-locale", () => ({ getServerLocale: async () => "es" as const }));

import PublicProfilePage, { generateMetadata } from "../../../app/profile/[address]/page";
import { apiBaseUrl } from "../mocks/handlers";
import { server } from "../server";
import { TestWrapper } from "../utils";

const W = "0x" + "b".repeat(40);

describe("/profile/[address] page", () => {
  it("renders a localized heading and the public profile for the address in the URL, with no wallet", async () => {
    server.use(
      http.get(`${apiBaseUrl}/wallets/${W}/reputation`, () => HttpResponse.json({ address: W, communities: [] })),
      http.get(`${apiBaseUrl}/wallets/${W}/sbts`, () => HttpResponse.json({ address: W, communities: [], items: [] }))
    );
    const ui = await PublicProfilePage({ params: Promise.resolve({ address: W }) });
    render(<TestWrapper>{ui}</TestWrapper>);
    expect(screen.getByRole("heading", { level: 1, name: "Perfil público" })).toBeInTheDocument();
    expect(screen.getByText("0xbbbbbb...bbbbbb")).toBeInTheDocument();
  });

  it("exposes localized metadata", async () => {
    const meta = await generateMetadata();
    expect(meta.title).toBe("Perfil público | Shift");
  });
});
