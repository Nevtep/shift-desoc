import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ContractFunctionExecutionError, ContractFunctionRevertedError, encodeErrorResult, type Abi } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WriteFailedError } from "../../../lib/admin/write-surface";

const SBT = "0x00000000000000000000000000000000000000b7";
const AM = "0x00000000000000000000000000000000000000a2";
const TOKEN = "0x00000000000000000000000000000000000000C1";
const SECOND = "0x00000000000000000000000000000000000000c2";
const WALLET = "0x00000000000000000000000000000000000000d1";
const HASH = `0x${"ab".repeat(32)}`;
const UNIT = 10n ** 18n;

type Form = {
  functionName: string;
  target?: string;
  targetId?: string;
  accessManager?: string;
  unrestricted?: boolean;
  waitForReceipt?: boolean;
  fields: Array<{ name: string }>;
  buildArgs: (v: Record<string, unknown>) => unknown[];
  summary: (v: Record<string, unknown>) => string;
  mapError?: (e: unknown) => string;
  onSuccess?: () => void;
};
const state = vi.hoisted(() => ({
  forms: [] as Form[],
  account: undefined as string | undefined,
  modules: {} as Record<string, unknown>,
  installed: {} as Record<string, unknown>,
  token: {} as Record<string, unknown>,
  check: {} as Record<string, unknown>,
  checked: [] as Array<string | null>,
  catalog: {} as Record<string, unknown>,
  client: undefined as Record<string, unknown> | undefined,
  deploy: undefined as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("wagmi", () => ({ useChainId: () => 84532, useAccount: () => ({ address: state.account }), usePublicClient: () => state.client }));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => state.modules }));
vi.mock("../../../hooks/useWriteContract", () => ({ useDeployContract: () => ({ deployContractAsync: state.deploy }) }));
vi.mock("../../../hooks/useValuableActionCatalog", () => ({ useValuableActionCatalog: () => state.catalog }));
vi.mock("../../../hooks/useCommunityToken", () => ({
  useInstalledTokens: () => ({ refetch: vi.fn(), isError: false, ...state.installed }),
  useTokenState: () => ({ refetch: vi.fn(), isError: false, ...state.token }),
  useTokenCheck: (address: string | null) => {
    state.checked.push(address);
    return { refetch: vi.fn(), isError: false, isChecking: false, ...(address ? state.check : {}) };
  },
}));
vi.mock("../../../components/admin/module-call-form", () => ({
  ModuleCallForm: (props: Form) => {
    state.forms.push(props);
    return <div data-testid={`form-${props.functionName}`} />;
  },
}));

import { CommunityTokenPanel } from "../../../components/settings/community-token-panel";
import { COMMUNITY_TOKEN_ABI } from "../../../lib/addons/community-token";
import { getCommunityTokenI18n } from "../../../lib/i18n-community-token";

const t = getCommunityTokenI18n("en");
const form = (name: string) => state.forms.filter((f) => f.functionName === name).at(-1)!;
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  window.localStorage.clear();
  state.forms = [];
  state.checked = [];
  state.account = WALLET;
  state.modules = { modules: { valuableActionSBT: SBT, accessManager: AM }, isError: false };
  state.installed = { tokens: [] };
  state.token = {
    state: { address: TOKEN, name: "Harvest", symbol: "HRV", supply: 75n * UNIT, balance: 25n * UNIT, amounts: new Map([[3, 25n * UNIT], [4, 0n]]) },
  };
  state.check = { check: { problems: [], token: { address: TOKEN, name: "Harvest", symbol: "HRV", supply: 0n } } };
  state.catalog = { items: [{ actionId: 3, title: "Harvest day", isActive: true }, { actionId: 4, title: "Old task", isActive: false }], isError: false };
  state.deploy = vi.fn(async () => HASH);
  state.client = {
    estimateGas: vi.fn(async () => 1n),
    waitForTransactionReceipt: vi.fn(async () => ({ status: "success", contractAddress: TOKEN })),
  };
});

describe("CommunityTokenPanel before the installation (SHI-330)", () => {
  it("says that the token has no backing and no cap", () => {
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.getByTestId("community-token-warning").textContent).toBe(t.warning);
    expect(t.warning).toMatch(/no backing/i);
    expect(t.warning).toMatch(/no (supply )?cap/i);
    expect(getCommunityTokenI18n("es").warning).toMatch(/sin respaldo.*sin tope/i);
  });

  it("deploys with the SBT of the community and the chosen name, then checks the new address", async () => {
    render(<CommunityTokenPanel communityId={1} />);
    fill(t.name, " Harvest ");
    fill(t.symbol, "HRV");
    fireEvent.click(screen.getByRole("button", { name: t.deploy }));
    await waitFor(() => expect(screen.getByLabelText(t.address)).toHaveValue(TOKEN));
    expect(state.deploy).toHaveBeenCalledWith(expect.objectContaining({ args: [SBT, "Harvest", "HRV"], bytecode: expect.stringMatching(/^0x60/) }));
    expect(state.checked.at(-1)).toBe(TOKEN);
    // A reload, or the days of a vote, do not lose it
    expect(window.localStorage.getItem("community-token:84532:1")).toBe(TOKEN);
  });

  it("does not deploy without a name, a symbol or a wallet", () => {
    const { unmount } = render(<CommunityTokenPanel communityId={1} />);
    const button = () => screen.getByRole("button", { name: t.deploy });
    expect(button()).toBeDisabled();
    fill(t.name, "Harvest");
    fill(t.symbol, "  ");
    expect(button()).toBeDisabled();
    fill(t.symbol, "HRV");
    expect(button()).toBeEnabled();
    unmount();
    state.account = undefined;
    render(<CommunityTokenPanel communityId={1} />);
    fill(t.name, "Harvest");
    fill(t.symbol, "HRV");
    expect(button()).toBeDisabled();
  });

  it.each([
    ["the simulation fails", () => (state.client!.estimateGas = vi.fn(async () => Promise.reject(new Error("no funds")))), "no funds", 0],
    ["the transaction reverts", () => (state.client!.waitForTransactionReceipt = vi.fn(async () => ({ status: "reverted" }))), t.deployReverted, 1],
  ])("keeps no address when %s", async (_name, arrange, text, sent) => {
    arrange();
    render(<CommunityTokenPanel communityId={1} />);
    fill(t.name, "Harvest");
    fill(t.symbol, "HRV");
    fireEvent.click(screen.getByRole("button", { name: t.deploy }));
    expect((await screen.findByRole("alert")).textContent).toContain(text);
    expect(state.deploy).toHaveBeenCalledTimes(sent);
    expect(screen.getByLabelText(t.address)).toHaveValue("");
    expect(screen.queryByTestId("form-addAddon")).toBeNull();
  });

  it("offers the installation, direct or by proposal, only for the token that passed the checks", () => {
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.queryByTestId("form-addAddon")).toBeNull();
    fill(t.address, "not an address");
    expect(state.checked.at(-1)).toBeNull();
    fill(t.address, TOKEN);
    expect(screen.getByTestId("community-token-check").textContent).toContain("Harvest (HRV)");
    const add = form("addAddon");
    expect(add).toMatchObject({ targetId: "valuableActionSBT", target: SBT, accessManager: AM, fields: [], waitForReceipt: true });
    expect(add.unrestricted).toBeUndefined();
    expect(add.buildArgs({})).toEqual([TOKEN]);
  });

  it.each(["code", "authority", "name"] as const)("refuses a token with a wrong %s", (problem) => {
    state.check = { check: { problems: [problem], token: { address: TOKEN, name: "Harvest", symbol: "HRV", supply: 0n } } };
    render(<CommunityTokenPanel communityId={1} />);
    fill(t.address, TOKEN);
    expect(screen.getByRole("alert").textContent).toContain(t.problems[problem]);
    expect(screen.queryByTestId("form-addAddon")).toBeNull();
  });

  it("a failed or unfinished read never enables the installation", () => {
    const passed = state.check;
    state.check = { ...passed, isError: true };
    const { unmount } = render(<CommunityTokenPanel communityId={1} />);
    fill(t.address, TOKEN);
    expect(screen.getByRole("alert").textContent).toContain(t.checkFailed);
    expect(screen.queryByTestId("form-addAddon")).toBeNull();
    unmount();
    state.check = { ...passed, isChecking: true };
    render(<CommunityTokenPanel communityId={1} />);
    fill(t.address, TOKEN);
    expect(screen.queryByTestId("form-addAddon")).toBeNull();
  });

  it("offers nothing while the installed add-ons are unknown", () => {
    state.installed = { tokens: undefined, isLoading: true };
    const { unmount } = render(<CommunityTokenPanel communityId={1} />);
    expect(screen.queryByRole("button", { name: t.deploy })).toBeNull();
    unmount();
    state.installed = { tokens: undefined, isError: true };
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.getByRole("alert").textContent).toBe(t.readError);
    expect(screen.queryByRole("button", { name: t.deploy })).toBeNull();
    expect(state.forms).toEqual([]);
  });

  it("says so when the contracts of the community cannot be read", () => {
    state.modules = { modules: null, isError: true };
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.getByRole("alert").textContent).toBe(t.readError);
  });
});

describe("CommunityTokenPanel with an installed token (SHI-330)", () => {
  beforeEach(() => {
    state.installed = { tokens: [TOKEN] };
  });

  it("shows the supply, the balance of the member and what each action pays, and no deploy", () => {
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.getByTestId("community-token-supply").textContent).toContain("75 HRV");
    expect(screen.getByTestId("community-token-balance").textContent).toContain("25 HRV");
    expect(screen.getByTestId("community-token-amount-3").textContent).toMatch(/Harvest day.*25 HRV/);
    expect(screen.getByTestId("community-token-amount-4").textContent).toContain(t.nothing);
    expect(screen.queryByRole("button", { name: t.deploy })).toBeNull();
    expect(screen.getByTestId("community-token-warning")).toBeInTheDocument();
  });

  it("asks to connect a wallet instead of showing a balance of zero", () => {
    state.account = undefined;
    state.token = { state: { ...(state.token.state as object), balance: null } };
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.getByTestId("community-token-balance").textContent).toContain(t.connect);
  });

  it("sets an amount, direct or by proposal, in units of 18 decimals", () => {
    render(<CommunityTokenPanel communityId={1} />);
    const set = form("setAmount");
    expect(set).toMatchObject({ targetId: "communityToken", target: TOKEN, accessManager: AM, waitForReceipt: true });
    expect(set.unrestricted).toBeUndefined();
    expect(set.buildArgs({ action: 3n, amount: "2.5" })).toEqual([3n, 25n * 10n ** 17n]);
    expect(set.buildArgs({ action: 3n, amount: "0" })).toEqual([3n, 0n]);
    expect(set.summary({ action: 3n, amount: "2.5" })).toContain("2.5 HRV");
    expect(() => set.buildArgs({ action: 3n, amount: "1,5" })).toThrow(t.amountInvalid);
    expect(() => set.buildArgs({ action: 0n, amount: "1" })).toThrow(t.actionInvalid);
  });

  it("pays a missed SBT from any wallet and explains a refusal", () => {
    render(<CommunityTokenPanel communityId={1} />);
    const pay = form("payMissed");
    expect(pay).toMatchObject({ target: TOKEN, unrestricted: true });
    expect(pay.buildArgs({ tokenId: 9n })).toEqual([9n]);
    const abi = COMMUNITY_TOKEN_ABI as Abi;
    const data = encodeErrorResult({ abi, errorName: "NothingToPay", args: [9n] });
    const revert = new ContractFunctionRevertedError({ abi, data, functionName: "payMissed" });
    const cause = new ContractFunctionExecutionError(revert, { abi, args: [9n], functionName: "payMissed" });
    expect(pay.mapError!(new WriteFailedError("x", { cause }))).toBe(t.nothingToPay);
    expect(pay.mapError!(new Error("node down"))).toBe("node down");
  });

  it("offers no action when the token cannot be read", () => {
    state.token = { state: undefined, isError: true };
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.getByRole("alert").textContent).toBe(t.readError);
    expect(state.forms).toEqual([]);
  });

  it("keeps the amount form and says so when the list of actions cannot be read", () => {
    state.catalog = { items: [], isError: true };
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.getByRole("alert").textContent).toBe(t.actionsError);
    expect(screen.getByTestId("form-setAmount")).toBeInTheDocument();
  });

  it("with two installed, the proposal builder could pick the wrong one: it gives the data of the call instead", () => {
    state.installed = { tokens: [TOKEN, SECOND] };
    render(<CommunityTokenPanel communityId={1} />);
    const targets = state.forms.filter((f) => f.functionName === "setAmount");
    expect(targets.map((f) => f.target)).toEqual([TOKEN, SECOND]);
    for (const f of targets) expect(f.targetId).toBeUndefined();
  });
});
