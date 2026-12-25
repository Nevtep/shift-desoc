import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DirectProposalCreateContainer } from "../../../components/governance/direct-proposal-create.container";
import { persistModuleCallDraft } from "../../../lib/admin/module-call";
import { mockWagmiHooks, renderWithProviders } from "../utils";

const CATALOG = "0x00000000000000000000000000000000000000c1";
const MODULES = { governor: "0x0000000000000000000000000000000000000060", storeCatalog: CATALOG };

vi.mock("../../../hooks/useCommunityModules", async () => {
  const actual = await vi.importActual<typeof import("../../../hooks/useCommunityModules")>("../../../hooks/useCommunityModules");
  return { ...actual, useCommunityModules: () => ({ modules: MODULES, isLoading: false, isFetching: false, isError: false, error: null }) };
});
vi.mock("../../../hooks/useTreasuryCustody", () => ({ useTreasuryCustody: () => ({ data: null }) }));

const OFFER = {
  stockType: 1,
  provider: "0x0000000000000000000000000000000000000000",
  productId: 0n,
  basePrice: 25_000_000n,
  stock: 0n,
  projectId: 0n,
  currency: "0x0000000000000000000000000000000000000000",
  deliveryRole: `0x${"0".repeat(64)}`,
  metadataURI: "ipfs://offer",
};

beforeEach(() => {
  window.sessionStorage.clear();
  mockWagmiHooks({ connected: true });
});

describe("store offers in governance-managed mode (SHI-335)", () => {
  it.each([
    ["createOffer", [OFFER, 0n]],
    ["updateOffer", [1n, true, 0n, 0n]],
    ["addStock", [1n, 2n, 0n]],
    ["removeStock", [1n, 2n, 0n]],
  ])("a prepared %s call passes the composer allowlist", async (functionName, args) => {
    persistModuleCallDraft(1, { targetId: "storeCatalog", functionName, args, summary: "Offer" });
    const upload = vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: "stop here" }), { status: 500 }));
    renderWithProviders(<DirectProposalCreateContainer communityId={1} moduleCallTemplate />);
    await screen.findByText(/Prepared module call loaded/i);
    await userEvent.type(screen.getByLabelText(/details|description/i), "d");
    await userEvent.click(screen.getByRole("button", { name: /create proposal|submit/i }));
    await waitFor(() => expect(upload).toHaveBeenCalledWith("/api/ipfs/upload", expect.anything()));
    expect(document.body.textContent).not.toContain("[object Object]");
    upload.mockRestore();
  });
});
