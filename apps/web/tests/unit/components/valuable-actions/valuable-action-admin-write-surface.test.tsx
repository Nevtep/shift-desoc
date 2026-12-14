import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "0x00000000000000000000000000000000000000a1";
const AM = "0x00000000000000000000000000000000000000a2";
const REGISTRY = "0x00000000000000000000000000000000000000b3";
const TIMELOCK = "0x00000000000000000000000000000000000000d4";
const GOVERNOR = "0x00000000000000000000000000000000000000e5";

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
  useWriteContract: () => ({ writeContractAsync: vi.fn() }),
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
  ValuableActionActivationControls: ({ mode }: { mode: string }) => <div data-testid="activation-mode">{mode}</div>,
}));

import { ValuableActionAdminPanel } from "../../../../components/valuable-actions/valuable-action-admin-panel";

const action = { actionId: 7, title: "t", isActive: false, evidenceSpecCid: "" } as never;
const renderPanel = (props: Partial<Parameters<typeof ValuableActionAdminPanel>[0]> = {}) =>
  render(<ValuableActionAdminPanel communityId={1} action={action} boundaryValid isConnected canCreate {...props} />);

beforeEach(() => {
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
});
