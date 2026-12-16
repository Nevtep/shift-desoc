import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toFunctionSelector } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as wagmi from "wagmi";

import { DraftCreateForm } from "../../../components/drafts/draft-create-form";
import { DirectProposalCreateContainer } from "../../../components/governance/direct-proposal-create.container";
import { mockWagmiHooks, renderWithProviders } from "../utils";

const ACCESS = "0x00000000000000000000000000000000000000ac";
const TIMELOCK = "0x000000000000000000000000000000000000007e";
const FACTORY = "0x00000000000000000000000000000000000000f1";
const GOVERNOR = "0x0000000000000000000000000000000000000060";
const DRAFTS = "0x0000000000000000000000000000000000000200";
// The registry's access manager and timelock entries are stale on purpose: only the factory and the Governor are trusted.
const MODULES = {
  accessManager: "0x00000000000000000000000000000000000000de",
  timelock: "0x00000000000000000000000000000000000000ad",
  projectFactory: FACTORY,
  governor: GOVERNOR,
  draftsManager: DRAFTS,
};
const OTHER_FACTORY = "0x00000000000000000000000000000000000000f2";
const STATUS_SELECTOR = toFunctionSelector("setProjectStatus(uint256,uint8)");

const state = vi.hoisted(() => ({
  allowed: false,
  calls: [] as { address: string; args: unknown[] }[],
  factory: "",
  unreadable: "",
  hang: false,
}));

vi.mock("../../../lib/contracts", async () => {
  const actual = await vi.importActual<typeof import("../../../lib/contracts")>("../../../lib/contracts");
  return { ...actual, getContractConfig: () => ({ address: "0x0000000000000000000000000000000000000002", abi: [] }) };
});
vi.mock("../../../hooks/useCommunityModules", async () => {
  const actual = await vi.importActual<typeof import("../../../hooks/useCommunityModules")>("../../../hooks/useCommunityModules");
  return { ...actual, useCommunityModules: () => ({ modules: MODULES, isLoading: false, isFetching: false, isError: false, error: null }) };
});
vi.mock("../../../hooks/useTreasuryCustody", () => ({ useTreasuryCustody: () => ({ data: null }) }));

const readContract = vi.fn(async ({ address, functionName, args }: { address: string; functionName: string; args?: unknown[] }) => {
  if (functionName === state.unreadable) throw new Error("unreadable");
  if (functionName === "authority") return ACCESS;
  if (functionName === "governor") return GOVERNOR;
  if (functionName === "timelock") return TIMELOCK;
  if (state.hang) return new Promise(() => undefined);
  state.calls.push({ address, args: args ?? [] });
  return [state.allowed, 0];
});

beforeEach(() => {
  state.allowed = false;
  state.calls = [];
  state.factory = FACTORY;
  state.unreadable = "";
  state.hang = false;
  vi.spyOn(wagmi, "usePublicClient").mockReturnValue({ readContract } as never);
  vi.spyOn(wagmi, "useReadContract").mockImplementation((config: any) =>
    ({
      data:
        config?.functionName === "getCommunityModules"
          ? { ...MODULES, projectFactory: String(config.args?.[0]) === "2" ? OTHER_FACTORY : state.factory }
          : undefined,
      isLoading: false,
      isError: false,
    }) as never,
  );
  mockWagmiHooks({ connected: true });
});

const factoryOption = () => screen.getByRole("option", { name: /^ProjectFactory/ }) as HTMLOptionElement;

const addStatusAction = async () => {
  await userEvent.selectOptions(screen.getByLabelText(/Target contract/i), "projectFactory");
  await userEvent.selectOptions(screen.getByLabelText(/Action signature/i), "setProjectStatus(uint256,uint8)");
  await userEvent.type(screen.getByLabelText(/^id/i), "1");
  await userEvent.type(screen.getByLabelText(/^next/i), "1");
  await userEvent.click(screen.getByRole("button", { name: /^Add action$/i }));
};

describe.each([
  ["draft composer", () => <DraftCreateForm mode="expert" />],
  ["direct proposal composer", () => <DirectProposalCreateContainer communityId={1} />],
])("ProjectFactory authority in the %s (SHI-287)", (_name, element) => {
  const open = async () => {
    renderWithProviders(element());
    const mode = screen.queryByRole("option", { name: /^Expert/ });
    if (mode) await userEvent.selectOptions(mode.closest("select")!, "expert");
  };

  it("is disabled with the reason while the timelock lacks the role", async () => {
    await open();
    await waitFor(() => expect(factoryOption().textContent).toMatch(/timelock/i));
    expect(factoryOption().disabled).toBe(true);
    expect(state.calls).toContainEqual({ address: ACCESS, args: [TIMELOCK, FACTORY, STATUS_SELECTOR] });
  });

  it.each(["authority", "timelock"])("stays disabled when %s() cannot be read", async (fn) => {
    state.allowed = true;
    state.unreadable = fn;
    await open();
    await waitFor(() => expect(factoryOption().textContent).toMatch(/timelock/i));
    expect(factoryOption().disabled).toBe(true);
  });

  it("is selectable once the timelock can call it", async () => {
    state.allowed = true;
    await open();
    await waitFor(() => expect(factoryOption().disabled).toBe(false));
  });
});

describe("ProjectFactory authority is re-checked on submission", () => {
  it("refuses a draft when the timelock lost the role after the action was added", async () => {
    state.allowed = true;
    const alert = vi.spyOn(window, "alert").mockImplementation(() => undefined);
    const upload = vi.spyOn(global, "fetch");
    renderWithProviders(<DraftCreateForm mode="expert" />);
    await waitFor(() => expect(factoryOption().disabled).toBe(false));
    await addStatusAction();
    await userEvent.type(screen.getByLabelText(/Draft content/i), "body");
    state.allowed = false;
    await userEvent.click(screen.getByRole("button", { name: /Create draft/i }));
    await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringMatching(/timelock/i)));
    expect(upload).not.toHaveBeenCalled();
    alert.mockRestore();
  });

  it("refuses a direct proposal when the timelock lost the role after the action was added", async () => {
    state.allowed = true;
    const upload = vi.spyOn(global, "fetch");
    renderWithProviders(<DirectProposalCreateContainer communityId={1} />);
    await userEvent.selectOptions(screen.getByRole("option", { name: /^Expert/ }).closest("select")!, "expert");
    await waitFor(() => expect(factoryOption().disabled).toBe(false));
    await addStatusAction();
    await userEvent.type(screen.getByLabelText(/title/i), "t");
    await userEvent.type(screen.getByLabelText(/summary/i), "s");
    await userEvent.type(screen.getByLabelText(/details|description/i), "d");
    state.allowed = false;
    await userEvent.click(screen.getByRole("button", { name: /create proposal|submit/i }));
    await waitFor(() => expect(screen.getByText(/timelock/i, { selector: "p, div, span" })).toBeInTheDocument());
    expect(upload).not.toHaveBeenCalled();
  });
});

describe("ProjectFactory submission guards", () => {
  const openDraft = async () => {
    state.allowed = true;
    renderWithProviders(<DraftCreateForm mode="expert" />);
    await waitFor(() => expect(factoryOption().disabled).toBe(false));
    await addStatusAction();
    await userEvent.type(screen.getByLabelText(/Draft content/i), "body");
  };

  it("refuses a queued action that targets another community's factory", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => undefined);
    const upload = vi.spyOn(global, "fetch");
    await openDraft();
    const community = screen.getByLabelText(/Community ID/i);
    await userEvent.clear(community);
    await userEvent.type(community, "2");
    await userEvent.click(screen.getByRole("button", { name: /Create draft/i }));
    await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringMatching(/another community/i)));
    expect(upload).not.toHaveBeenCalled();
    alert.mockRestore();
  });

  it("disables the draft submit button while the authority check is in flight", async () => {
    await openDraft();
    state.hang = true;
    const button = screen.getByRole("button", { name: /Create draft/i }) as HTMLButtonElement;
    await userEvent.click(button);
    expect(button.disabled).toBe(true);
  });

  it("disables the proposal submit button while the authority check is in flight", async () => {
    state.allowed = true;
    renderWithProviders(<DirectProposalCreateContainer communityId={1} />);
    await userEvent.selectOptions(screen.getByRole("option", { name: /^Expert/ }).closest("select")!, "expert");
    await waitFor(() => expect(factoryOption().disabled).toBe(false));
    await addStatusAction();
    await userEvent.type(screen.getByLabelText(/title/i), "t");
    await userEvent.type(screen.getByLabelText(/summary/i), "s");
    await userEvent.type(screen.getByLabelText(/details|description/i), "d");
    state.hang = true;
    const button = screen.getByRole("button", { name: /create proposal|submit/i }) as HTMLButtonElement;
    await userEvent.click(button);
    await waitFor(() => expect(button.disabled).toBe(true));
  });
});
