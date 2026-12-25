import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "0x00000000000000000000000000000000000000a1";
const AM = "0x00000000000000000000000000000000000000a2";
const REGISTRY = "0x00000000000000000000000000000000000000b3";
const TIMELOCK = "0x00000000000000000000000000000000000000d4";
const GOVERNOR = "0x00000000000000000000000000000000000000e5";

const write = vi.hoisted(() => vi.fn());
const net = { wallet: [false, 0] as [boolean, number], timelock: [false, 0] as [boolean, number], governor: false };
const client = {
  simulateContract: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
    if (functionName === "canCall") return args[0] === ME ? net.wallet : net.timelock;
    if (functionName === "getTargetFunctionRole") return 17n;
    throw new Error("unexpected");
  },
};

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "connected", address: ME }),
  usePublicClient: () => client,
  useWriteContract: () => ({ writeContractAsync: write }),
}));
vi.mock("../../../../hooks/useCommunityModules", async (orig) => {
  const actual = await orig<typeof import("../../../../hooks/useCommunityModules")>();
  return {
    ...actual,
    useCommunityModules: () => ({
      isLoading: false,
      modules: net.governor
        ? { accessManager: AM, valuableActionRegistry: REGISTRY, governor: GOVERNOR, timelock: TIMELOCK }
        : { accessManager: AM, valuableActionRegistry: REGISTRY },
    }),
  };
});
vi.mock("../../../../hooks/useValuableActionAdminMutations", () => ({
  useValuableActionAdminMutations: () => ({ create: { mutateAsync: vi.fn() }, edit: { mutateAsync: vi.fn() } }),
}));
vi.mock("../../../../components/valuable-actions/valuable-action-form", () => ({ ValuableActionForm: () => <div /> }));
vi.mock("../../../../components/valuable-actions/valuable-action-activation-controls", () => ({
  ValuableActionActivationControls: ({ mode, onToggle }: { mode: string; onToggle: () => void }) => (
    <div>
      <span data-testid="activation-mode">{mode}</span>
      <button type="button" onClick={onToggle}>
        toggle-activation
      </button>
    </div>
  ),
}));

import { ValuableActionAdminPanel } from "../../../../components/valuable-actions/valuable-action-admin-panel";

const action = { actionId: 7, title: "t", isActive: false, evidenceSpecCid: "" } as never;
const renderPanel = (props: Partial<Parameters<typeof ValuableActionAdminPanel>[0]> = {}) =>
  render(<ValuableActionAdminPanel communityId={1} action={action} boundaryValid isConnected canCreate {...props} />);

beforeEach(() => {
  write.mockReset();
  client.simulateContract.mockReset().mockResolvedValue({ request: { simulated: true } });
  client.waitForTransactionReceipt.mockReset().mockResolvedValue({ status: "success" });
  net.wallet = [false, 0];
  net.timelock = [false, 0];
  net.governor = false;
});

describe("ValuableActionAdminPanel on useWriteSurface (F-06)", () => {
  it("Admin-managed: a wallet without the role is blocked with the role name, not offered a governance path", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByText(/needs role Valuable actions: moderator|requiere el rol Acciones valiosas: moderator/)).toBeInTheDocument());
    expect(screen.getByTestId("activation-mode").textContent).toBe("blocked");
  });

  it("Governance-managed: the same wallet is routed to the governance path", async () => {
    net.governor = true;
    net.timelock = [true, 0];
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("activation-mode").textContent).toBe("governance_required"));
  });

  it("direct write when the wallet can call", async () => {
    net.wallet = [true, 0];
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("activation-mode").textContent).toBe("direct_write"));
  });

  it("create is a member action (not restricted): direct without any AccessManager role", async () => {
    renderPanel({ action: null });
    await waitFor(() => expect(screen.queryByText(/Checking authority|Verificando autoridad/)).toBeNull());
    expect(screen.queryByText(/needs role|requiere el rol/)).toBeNull();
  });

  it("deactivating shows a distinct 'waiting for your signature' state, then confirms", async () => {
    net.wallet = [true, 0];
    let sign: (hash: string) => void = () => {};
    write.mockImplementation(() => new Promise<string>((resolve) => (sign = resolve)));
    renderPanel({ action: { actionId: 7, title: "t", isActive: true, evidenceSpecCid: "" } as never });
    await waitFor(() => expect(screen.getByTestId("activation-mode").textContent).toBe("direct_write"));
    fireEvent.click(screen.getByRole("button", { name: "toggle-activation" }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(screen.getByText(/Waiting for your signature|Esperando tu firma/)).toBeInTheDocument();
    expect(screen.queryByText(/Simulating|Simulando/)).toBeNull();
    sign("0xhash");
    await waitFor(() => expect(screen.queryByText(/Waiting for your signature|Esperando tu firma/)).toBeNull());
  });

  it("a rejected signature shows the neutral message, not a failure", async () => {
    net.wallet = [true, 0];
    write.mockRejectedValue(Object.assign(new Error("x"), { name: "UserRejectedRequestError", shortMessage: "User rejected the request." }));
    renderPanel({ action: { actionId: 7, title: "t", isActive: true, evidenceSpecCid: "" } as never });
    await waitFor(() => expect(screen.getByTestId("activation-mode").textContent).toBe("direct_write"));
    fireEvent.click(screen.getByRole("button", { name: "toggle-activation" }));
    await screen.findByText(/You rejected the signature|Rechazaste la firma/);
    expect(screen.queryByText(/simulation|simulación/i)).toBeNull();
  });
});
