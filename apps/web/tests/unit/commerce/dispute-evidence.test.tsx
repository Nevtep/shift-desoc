import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  result: { data: null as unknown, isLoading: false, isError: false },
  paths: [] as string[],
}));

vi.mock("../../../hooks/useApiQuery", () => ({
  useApiQuery: (_key: unknown, path: string) => {
    state.paths.push(path);
    return state.result;
  },
}));

import { DisputeEvidence } from "../../../components/commerce/dispute-evidence";
import { getDisputesI18n } from "../../../lib/i18n-commerce-disputes";

const t = getDisputesI18n();
const row = (id: string, uri: string) => ({ id, party: "0x00000000000000000000000000000000000000a1", uri, txHash: "0xabc", at: "2026-12-01T10:00:00.000Z" });

beforeEach(() => {
  state.result = { data: null, isLoading: false, isError: false };
  state.paths = [];
});

describe("DisputeEvidence (SHI-295)", () => {
  it("lists each submission with party, date and link from the evidence endpoint", () => {
    state.result.data = { evidence: [row("1", "https://example.org/a.pdf"), row("2", "ipfs://bafyproof")] };
    render(<DisputeEvidence communityId={1} disputeId="5" />);
    expect(state.paths[0]).toBe("/communities/1/disputes/5/evidence?limit=200");
    expect(screen.getByRole("link", { name: "https://example.org/a.pdf" }).getAttribute("href")).toBe("https://example.org/a.pdf");
    expect(screen.getByRole("link", { name: "ipfs://bafyproof" }).getAttribute("href")).toBe("https://gateway.pinata.cloud/ipfs/bafyproof");
    expect(screen.getAllByRole("listitem")[0].textContent).toContain("0x0000…00a1");
    expect(screen.getAllByRole("listitem")[0].textContent).toContain("2026-12-01");
  });

  it("never turns an unsafe URI into a link", () => {
    state.result.data = { evidence: [row("1", "javascript:alert(1)")] };
    render(<DisputeEvidence communityId={1} disputeId="5" />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("javascript:alert(1)")).toBeTruthy();
  });

  it("says there is none, or that it could not be loaded", () => {
    state.result.data = { evidence: [] };
    const { rerender } = render(<DisputeEvidence communityId={1} disputeId="5" />);
    expect(screen.getByText(t.noEvidence)).toBeTruthy();
    state.result = { data: null, isLoading: false, isError: true };
    rerender(<DisputeEvidence communityId={1} disputeId="5" />);
    expect(screen.getByText(t.evidenceUnavailable)).toBeTruthy();
    expect(screen.queryByText(t.noEvidence)).toBeNull();
  });

  it("says when the list is cut at the page limit", () => {
    state.result.data = { evidence: Array.from({ length: 200 }, (_, i) => row(String(i), "plain note")) };
    render(<DisputeEvidence communityId={1} disputeId="5" />);
    expect(screen.getByText(t.evidenceTruncated)).toBeTruthy();
  });
});
