import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DirectProposalCreateContainer } from "../../../components/governance/direct-proposal-create.container";
import { persistModuleCallDraft } from "../../../lib/admin/module-call";
import { mockWagmiHooks, renderWithProviders } from "../utils";

const TOKEN = "0x00000000000000000000000000000000000000c1";
const SECOND = "0x00000000000000000000000000000000000000c2";
const installed = vi.hoisted(() => ({ tokens: undefined as string[] | undefined }));

vi.mock("../../../hooks/useCommunityModules", async () => {
  const actual = await vi.importActual<typeof import("../../../hooks/useCommunityModules")>("../../../hooks/useCommunityModules");
  const modules = { governor: "0x0000000000000000000000000000000000000060", valuableActionSBT: "0x00000000000000000000000000000000000000b7" };
  return { ...actual, useCommunityModules: () => ({ modules, isLoading: false, isFetching: false, isError: false, error: null }) };
});
vi.mock("../../../hooks/useTreasuryCustody", () => ({ useTreasuryCustody: () => ({ data: null }) }));
vi.mock("../../../hooks/useCommunityToken", () => ({ useInstalledTokens: () => ({ data: installed.tokens }) }));

beforeEach(() => {
  window.sessionStorage.clear();
  mockWagmiHooks({ connected: true });
  installed.tokens = [TOKEN];
});

/** Opens the prepared call and submits the proposal as far as its first upload. */
async function submit(draft: { targetId: "valuableActionSBT" | "communityToken"; functionName: string; args: unknown[]; target?: string }) {
  persistModuleCallDraft(1, { ...draft, summary: "Token" });
  const upload = vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: "stop here" }), { status: 500 }));
  renderWithProviders(<DirectProposalCreateContainer communityId={1} moduleCallTemplate />);
  await screen.findByRole("button", { name: /create proposal|submit/i });
  const uploads = () => upload.mock.calls.filter(([url]) => url === "/api/ipfs/upload").length;
  return { uploads, finish: () => upload.mockRestore() };
}

describe("community token in governance-managed mode (SHI-330)", () => {
  it.each([
    ["install", { targetId: "valuableActionSBT" as const, functionName: "addAddon", args: [TOKEN] }],
    ["set an amount", { targetId: "communityToken" as const, functionName: "setAmount", args: [3n, 25n * 10n ** 18n] }],
  ])("a prepared call to %s passes the composer allowlist", async (_name, draft) => {
    const { uploads, finish } = await submit(draft);
    await screen.findByText(/Prepared module call loaded/i);
    await userEvent.type(screen.getByLabelText(/details|description/i), "d");
    await userEvent.click(screen.getByRole("button", { name: /create proposal|submit/i }));
    await waitFor(() => expect(uploads()).toBeGreaterThan(0));
    finish();
  });

  it.each([
    ["no token", []],
    ["two tokens", [TOKEN, SECOND]],
    ["unknown add-ons", undefined],
    ["another token than the one it was prepared for", [SECOND]],
  ])("does not load a change of amount with %s installed", async (_name, tokens) => {
    installed.tokens = tokens as string[] | undefined;
    const { uploads, finish } = await submit({ targetId: "communityToken", functionName: "setAmount", args: [3n, 1n], target: TOKEN });
    expect(screen.queryByText(/Prepared module call loaded/i)).toBeNull();
    if (tokens?.[0] === SECOND) expect(await screen.findByText(new RegExp(`prepared for ${TOKEN}.*now ${SECOND}.*not loaded`, "i"))).toBeInTheDocument();
    expect(uploads()).toBe(0);
    finish();
  });
});
