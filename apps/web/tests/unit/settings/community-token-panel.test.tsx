import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ContractFunctionExecutionError, ContractFunctionRevertedError, encodeErrorResult, getCreate2Address, type Abi } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WriteFailedError } from "../../../lib/admin/write-surface";

const SBT = "0x00000000000000000000000000000000000000b7";
const AM = "0x00000000000000000000000000000000000000a2";
const TOKEN = "0x00000000000000000000000000000000000000C1";
const SECOND = "0x00000000000000000000000000000000000000c2";
const REGISTRY = "0x00000000000000000000000000000000000000e1";
const DEPLOYER = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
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
  fields: Array<{ name: string; options?: Array<{ value: string; label: string }> }>;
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
  deployer: {} as Record<string, unknown>,
  code: {} as Record<string, string | undefined>,
  client: undefined as Record<string, unknown> | undefined,
  send: undefined as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("wagmi", () => ({ useChainId: () => 84532, useAccount: () => ({ address: state.account }), usePublicClient: () => state.client }));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => state.modules }));
vi.mock("../../../hooks/useWriteContract", () => ({ useSendTransaction: () => ({ sendTransactionAsync: state.send }) }));
vi.mock("../../../hooks/useCommunityToken", () => ({
  useInstalledTokens: () => ({ refetch: vi.fn(), isError: false, ...state.installed }),
  useHasTokenDeployer: () => ({ isError: false, ...state.deployer }),
  useTokenState: () => ({ refetch: vi.fn(), isError: false, ...state.token }),
  useTokenCheck: (address: string | null) => {
    state.checked.push(address);
    return { refetch: vi.fn(), isError: false, isFetching: false, ...(address ? state.check : {}) };
  },
}));
vi.mock("../../../components/admin/module-call-form", () => ({
  ModuleCallForm: (props: Form) => {
    state.forms.push(props);
    return <div data-testid={`form-${props.functionName}`} />;
  },
}));

import { CommunityTokenPanel } from "../../../components/settings/community-token-panel";
import { COMMUNITY_TOKEN_ABI, tokenDeployment } from "../../../lib/addons/community-token";
import { getCommunityTokenI18n } from "../../../lib/i18n-community-token";

const t = getCommunityTokenI18n("en");
const form = (name: string) => state.forms.filter((f) => f.functionName === name).at(-1)!;
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  window.localStorage.clear();
  state.forms = [];
  state.checked = [];
  state.account = WALLET;
  state.modules = { modules: { valuableActionSBT: SBT, valuableActionRegistry: REGISTRY, accessManager: AM }, isError: false };
  state.installed = { data: [] };
  state.token = {
    data: {
      address: TOKEN,
      name: "Harvest",
      symbol: "HRV",
      supply: 75n * UNIT,
      balance: 25n * UNIT,
      actions: [
        { id: 3, title: "Harvest day", active: true, paysTokens: true, amount: 25n * UNIT },
        { id: 4, title: "Old task", active: false, paysTokens: true, amount: 0n },
        { id: 5, title: "First aid course", active: true, paysTokens: false, amount: 0n },
      ],
    },
  };
  state.check = { data: { problems: [], token: { address: TOKEN, name: "Harvest", symbol: "HRV", supply: 0n } } };
  state.deployer = { data: true };
  state.code = {};
  // The deployer creates what it is asked for
  state.send = vi.fn(async ({ data }: { data: `0x${string}` }) => {
    const salt = `0x${data.slice(2, 66)}` as const;
    state.code[getCreate2Address({ from: DEPLOYER, salt, bytecode: `0x${data.slice(66)}` })] = "0x6000";
    return HASH;
  });
  state.client = {
    getBytecode: vi.fn(async ({ address }: { address: string }) => state.code[address]),
    estimateGas: vi.fn(async () => 1n),
    waitForTransactionReceipt: vi.fn(async () => ({ status: "success" })),
  };
});

describe("CommunityTokenPanel before the installation (SHI-330)", () => {
  it("says that the token has no backing and no cap, and who else can issue work SBTs", () => {
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.getByTestId("community-token-warning").textContent).toBe(t.warning);
    expect(t.warning).toMatch(/no backing and no supply cap/i);
    expect(getCommunityTokenI18n("es").warning).toMatch(/sin respaldo.*sin tope/i);
    for (const locale of ["en", "es"] as const) {
      const { warning } = getCommunityTokenI18n(locale);
      expect(warning).toContain("VALUABLE_ACTION_REGISTRY_ISSUER_ROLE");
      expect(warning).toContain("VALUABLE_ACTION_SBT_MANAGER_ROLE");
      expect(warning).not.toMatch(/only be issued|otra forma/i);
    }
  });

  const create = (name: string, symbol: string) => {
    fill(t.name, name);
    fill(t.symbol, symbol);
    fireEvent.click(screen.getByRole("button", { name: t.deploy }));
  };

  it("creates the token through the fixed deployer and checks the address that the Manager calculated", async () => {
    const { address, data } = await tokenDeployment(SBT, "Harvest", "HRV");
    render(<CommunityTokenPanel communityId={1} />);
    create(" Harvest ", "HRV");
    await waitFor(() => expect(screen.getByLabelText(t.address)).toHaveValue(address));
    const request = { account: WALLET, to: DEPLOYER, data };
    expect(state.client!.estimateGas).toHaveBeenCalledWith(request);
    expect((state.send as ReturnType<typeof vi.fn>).mock.calls).toEqual([[request]]);
    expect(state.checked.at(-1)).toBe(address);
    // A reload, or the days of a vote, do not lose it
    expect(window.localStorage.getItem("community-token:84532:1")).toBe(address);
  });

  it("uses the token that already exists with that name and symbol, and sends nothing", async () => {
    const { address } = await tokenDeployment(SBT, "Harvest", "HRV");
    state.code[address] = "0x6000";
    render(<CommunityTokenPanel communityId={1} />);
    create("Harvest", "HRV");
    await waitFor(() => expect(screen.getByLabelText(t.address)).toHaveValue(address));
    expect(state.send).not.toHaveBeenCalled();
  });

  it("does not create a token without a name, a symbol or a wallet", () => {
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
    ["does not have the deployer", { data: false }, t.deployerMissing],
    ["does not answer", { data: undefined, isError: true }, t.readError],
    ["has not answered yet", { data: undefined }, null],
  ])("does not create a token when the network %s", (_name, deployer, text) => {
    state.deployer = deployer;
    render(<CommunityTokenPanel communityId={1} />);
    fill(t.name, "Harvest");
    fill(t.symbol, "HRV");
    expect(screen.getByRole("button", { name: t.deploy })).toBeDisabled();
    if (text) expect(screen.getByRole("alert").textContent).toBe(text);
    else expect(screen.queryByRole("alert")).toBeNull();
    expect(state.send).not.toHaveBeenCalled();
  });

  it.each([
    ["the simulation fails", () => (state.client!.estimateGas = vi.fn(async () => Promise.reject(new Error("no funds")))), "no funds", 0],
    ["the transaction reverts", () => (state.client!.waitForTransactionReceipt = vi.fn(async () => ({ status: "reverted" }))), t.deployReverted, 1],
  ])("keeps no address when %s", async (_name, arrange, text, sent) => {
    arrange();
    render(<CommunityTokenPanel communityId={1} />);
    create("Harvest", "HRV");
    expect((await screen.findByRole("alert")).textContent).toContain(text);
    expect(state.send).toHaveBeenCalledTimes(sent);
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

  it.each(["missing", "code", "origin", "authority", "name"] as const)("refuses a token with a wrong %s", (problem) => {
    state.check = { data: { problems: [problem], token: { address: TOKEN, name: "Harvest", symbol: "HRV", supply: 0n } } };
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
    state.check = { ...passed, isFetching: true };
    render(<CommunityTokenPanel communityId={1} />);
    fill(t.address, TOKEN);
    expect(screen.queryByTestId("form-addAddon")).toBeNull();
  });

  it("offers nothing while the installed add-ons are unknown", () => {
    state.installed = { data: undefined, isLoading: true };
    const { unmount } = render(<CommunityTokenPanel communityId={1} />);
    expect(screen.queryByRole("button", { name: t.deploy })).toBeNull();
    unmount();
    state.installed = { data: undefined, isError: true };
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
    state.installed = { data: [TOKEN] };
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
    state.token = { data: { ...(state.token.data as object), balance: null } };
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
  });

  it("pays a missed SBT from any wallet and explains a refusal", () => {
    render(<CommunityTokenPanel communityId={1} />);
    const pay = form("pay");
    expect(pay).toMatchObject({ target: TOKEN, unrestricted: true });
    expect(pay.buildArgs({ tokenId: 9n })).toEqual([9n]);
    const abi = COMMUNITY_TOKEN_ABI as Abi;
    const data = encodeErrorResult({ abi, errorName: "NothingToPay", args: [9n] });
    const revert = new ContractFunctionRevertedError({ abi, data, functionName: "pay" });
    const cause = new ContractFunctionExecutionError(revert, { abi, args: [9n], functionName: "pay" });
    expect(pay.mapError!(new WriteFailedError("x", { cause }))).toBe(t.nothingToPay);
    expect(pay.mapError!(new Error("node down"))).toBe("node down");
  });

  it("offers no action when the token cannot be read", () => {
    state.token = { data: undefined, isError: true };
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.getByRole("alert").textContent).toBe(t.readError);
    expect(state.forms).toEqual([]);
  });

  it("does not offer an amount for an action that issues a credential, and says why", () => {
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.getByTestId("community-token-amount-5").textContent).toContain(t.credential);
    expect(form("setAmount").fields[0]!.options!.map((o) => o.value)).toEqual(["3", "4"]);
    expect(screen.getByText(t.credentialsHelp)).toBeInTheDocument();
  });

  it("has no amount form when every action issues a credential", () => {
    const data = state.token.data as { actions: Array<{ paysTokens: boolean }> };
    state.token = { data: { ...data, actions: data.actions.filter((a) => !a.paysTokens) } };
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.queryByTestId("form-setAmount")).toBeNull();
    expect(screen.getByText(t.credentialsHelp)).toBeInTheDocument();
  });

  it("with two installed, the proposal builder could pick the wrong one: it gives the data of the call instead", () => {
    state.installed = { data: [TOKEN, SECOND] };
    render(<CommunityTokenPanel communityId={1} />);
    const targets = state.forms.filter((f) => f.functionName === "setAmount");
    expect(targets.map((f) => f.target)).toEqual([TOKEN, SECOND]);
    for (const f of targets) expect(f.targetId).toBeUndefined();
  });
});
