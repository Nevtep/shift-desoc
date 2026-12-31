import { HttpResponse, http } from "msw";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const locale = vi.hoisted(() => ({ value: "en" as "en" | "es" }));
vi.mock("../../../lib/i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/i18n")>();
  return { ...actual, getClientLocale: () => locale.value };
});

import { PublicProfile } from "../../../components/profile/public-profile";
import { getReputationI18n } from "../../../lib/i18n-reputation";
import { formatFirstSeen } from "../../../lib/profile/reputation";
import { apiBaseUrl } from "../mocks/handlers";
import { server } from "../server";
import { TestWrapper } from "../utils";

const W = "0x" + "b".repeat(40);
const community = (over: Record<string, unknown> = {}) => ({
  communityId: 3,
  communityName: null,
  counts: { WORK: 1 },
  reputationPoints: null,
  verifier: null,
  firstSeenAt: "2026-01-02T00:00:00Z",
  ...over,
});
const sbt = { communityId: 3, kind: "WORK", tokenId: "7", status: "active", label: null, outcome: null, detail: null, linkedTokenId: null, issuedAt: "2026-01-02T00:00:00Z", endedAt: null, txHash: null };

function mount(reputation: () => Response | Promise<Response>, sbts: unknown = { address: W, communities: [], items: [sbt] }) {
  server.use(
    http.get(`${apiBaseUrl}/wallets/${W}/reputation`, () => reputation()),
    http.get(`${apiBaseUrl}/wallets/${W}/sbts`, () => HttpResponse.json(sbts as never))
  );
  return render(
    <TestWrapper>
      <PublicProfile address={W} />
    </TestWrapper>
  );
}

describe("formatFirstSeen", () => {
  it("returns the ISO day, and null for an unparsable date instead of throwing", () => {
    expect(formatFirstSeen("2026-01-02T10:00:00Z")).toBe("2026-01-02");
    expect(formatFirstSeen("not a date")).toBeNull();
    expect(formatFirstSeen(null)).toBeNull();
  });
});

describe("PublicProfile", () => {
  it("does not crash on an invalid firstSeenAt", async () => {
    mount(() => HttpResponse.json({ address: W, communities: [community({ firstSeenAt: "garbage" })] }));
    expect(await screen.findByText(/Community #3/)).toBeInTheDocument();
  });

  it("localizes the fallback community name", async () => {
    locale.value = "es";
    try {
      mount(() => HttpResponse.json({ address: W, communities: [community()] }));
      expect(await screen.findByText("Comunidad #3")).toBeInTheDocument();
    } finally {
      locale.value = "en";
    }
  });

  it("still lists the wallet's SBTs from /sbts when the reputation endpoint is unavailable", async () => {
    mount(() => HttpResponse.json({ error: "x" }, { status: 404 }));
    const t = getReputationI18n("en").profile;
    expect(await screen.findByText(t.unavailable)).toBeInTheDocument();
    expect(await screen.findByText(/Work #7/)).toBeInTheDocument();
    expect(screen.getByText(t.community(3))).toBeInTheDocument();
  });
});
