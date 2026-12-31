import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const PC = "0x4444444444444444444444444444444444444444";
const AM = "0x5555555555555555555555555555555555555555";
const TIMELOCK = "0x00000000000000000000000000000000000000d4";
const GOVERNOR = "0x00000000000000000000000000000000000000e5";
const ME = "0x00000000000000000000000000000000000000a1";

const state = {
  /** wallet canCall result per setter name; default applies to the rest. */
  wallet: {} as Record<string, [boolean, number]>,
  walletDefault: [true, 0] as [boolean, number],
  timelockCanCall: [true, 0] as [boolean, number],
  governor: false,
  connected: true,
  readFails: false,
};
const selectorOf = (name: string) => resolveFunctionSelector(PARAM_CONTROLLER_ABI, name);
const client = {
  simulateContract: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
    if (state.readFails) throw new Error("rpc");
    if (functionName === "getTargetFunctionRole") return 0n;
    if (args[0] === ME) {
      const name = Object.keys(state.wallet).find((n) => selectorOf(n) === args[2]);
      return name ? state.wallet[name] : state.walletDefault;
    }
    return state.timelockCanCall;
  },
};

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: state.connected ? "connected" : "disconnected", address: state.connected ? ME : undefined }),
  usePublicClient: () => client,
  useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({
    isLoading: false,
    modules: state.governor
      ? { paramController: PC, accessManager: AM, governor: GOVERNOR, timelock: TIMELOCK }
      : { paramController: PC, accessManager: AM },
  }),
}));
vi.mock("../../../hooks/useParamGroups", async (orig) => {
  const actual = await orig<typeof import("../../../hooks/useParamGroups")>();
  return {
    ...actual,
    useParamGroups: () => ({
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
      values: {
        revenue: { investorShareCapBps: "50", workShareBps: "50" },
        cohort: { maxActiveCohorts: "3" },
        currency: { currencyObjectionWindow: "7" },
        verifier: { verifierPanelSize: "3", verifierMin: "2", maxPanelsPerEpoch: "5", useVPTWeighting: "true", maxWeightPerVerifier: "100", cooldownAfterFraud: "600" },
      },
    }),
  };
});

import { ParamsPanel } from "../../../components/params/params-panel";
import { PARAM_CONTROLLER_ABI } from "../../../hooks/useParamGroups";
import { resolveFunctionSelector } from "../../../lib/admin/module-call";

describe("ParamsPanel", () => {
  beforeEach(() => {
    state.wallet = {};
    state.walletDefault = [true, 0];
    state.timelockCanCall = [true, 0];
    state.governor = false;
    state.connected = true;
    state.readFails = false;
  });

  const banner = () => screen.getByTestId("authority-mode");

  it("renders every group with current values", () => {
    render(<ParamsPanel communityId={1} />);
    for (const id of ["revenue", "cohort", "currency", "verifier"]) {
      expect(screen.getByTestId(`param-group-${id}`)).toBeInTheDocument();
    }
    expect(screen.getAllByDisplayValue("50").length).toBe(2);
    expect(screen.getByDisplayValue("7")).toBeInTheDocument();
  });

  it("SHI-300: offers no field for the unconsumed verifier panel params", () => {
    render(<ParamsPanel communityId={1} />);
    const group = screen.getByTestId("param-group-verifier");
    expect(group.textContent).not.toMatch(/Panel size|Tamaño del panel|Minimum approvals|Mínimo de aprobaciones/);
    expect(group.querySelectorAll("input, select").length).toBe(4);
  });

  it("F-05: shows direct edit when every group setter is directly callable", async () => {
    render(<ParamsPanel communityId={1} />);
    await waitFor(() => expect(banner().textContent).toMatch(/Edición directa permitida|Direct edit allowed/));
  });

  it("SHI-441: the admin wallet edits directly while a timelock and a governor exist", async () => {
    state.governor = true;
    render(<ParamsPanel communityId={1} />);
    await waitFor(() => expect(banner().textContent).toMatch(/Edición directa permitida|Direct edit allowed/));
  });

  it("becomes a governance proposal once only the timelock holds the role", async () => {
    state.governor = true;
    state.walletDefault = [false, 0];
    render(<ParamsPanel communityId={1} />);
    await waitFor(() => expect(banner().textContent).toMatch(/propuesta de gobernanza|governance proposal/));
  });

  it("F-05: derives the banner from each setter, naming the group that is disabled", async () => {
    state.wallet = { setCohortParams: [false, 0] };
    render(<ParamsPanel communityId={1} />);
    await waitFor(() => expect(banner().textContent).toMatch(/Cohorts?: .*(requiere el rol|needs role)/));
    expect(banner().textContent).toMatch(/Edición directa permitida|Direct edit allowed/);
  });

  it("fails closed when authority cannot be read", async () => {
    state.readFails = true;
    render(<ParamsPanel communityId={1} />);
    await waitFor(() => expect(banner().textContent).toMatch(/No se pudo verificar la autoridad|Authority could not be verified/));
  });

  it("asks to connect a wallet when disconnected", () => {
    state.connected = false;
    render(<ParamsPanel communityId={1} />);
    expect(banner().textContent).toMatch(/Conectá una wallet|Connect a wallet/);
  });
});
