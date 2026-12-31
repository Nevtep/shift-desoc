import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const w = vi.hoisted(() => ({
  write: vi.fn(),
  simulate: vi.fn(),
  waitReceipt: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useParams: () => ({ id: "1" }) }));
vi.mock("wagmi", () => ({
  useAccount: () => ({ address: "0x00000000000000000000000000000000000000a1", status: "connected" }),
  useChainId: () => 84532,
  usePublicClient: () => ({ simulateContract: w.simulate, waitForTransactionReceipt: w.waitReceipt }),
  useWriteContract: () => ({ writeContractAsync: w.write }),
}));
vi.mock("../../../../hooks/useCommunityModules", () => ({
  COMMUNITY_MODULE_ABIS: { valuableActionRegistry: [] },
  useCommunityModules: () => ({ modules: { valuableActionRegistry: "0x00000000000000000000000000000000000000b2" } }),
}));
vi.mock("../../../../hooks/useValuableActionBoundary", () => ({ useValuableActionBoundary: () => ({ boundaryValid: true }) }));
vi.mock("../../../../hooks/useValuableActionCatalog", () => ({ useValuableActionCatalog: () => ({ items: [] }) }));
vi.mock("../../../../hooks/useValuableActionPending", () => ({
  useValuableActionPending: () => ({ data: [], isLoading: false, refetch: w.refetch }),
}));
vi.mock("../../../../hooks/useValuableActionReadiness", () => ({
  useValuableActionReadiness: () => ({ readiness: { status: "ready" } }),
}));
vi.mock("../../../../components/valuable-actions/valuable-action-admin-panel", () => ({ ValuableActionAdminPanel: () => null }));
vi.mock("../../../../components/valuable-actions/valuable-action-detail", () => ({ ValuableActionDetail: () => null }));
vi.mock("../../../../components/valuable-actions/valuable-action-list", () => ({ ValuableActionList: () => null }));
vi.mock("../../../../components/valuable-actions/valuable-action-readiness-banner", () => ({
  ValuableActionReadinessBanner: () => null,
}));
vi.mock("../../../../components/valuable-actions/valuable-action-pending-list", () => ({
  ValuableActionPendingList: (p: { onCancel: (id: number) => void; statusMessage: string | null; errorMessage: string | null }) => (
    <div>
      <button onClick={() => p.onCancel(5)}>cancel</button>
      <p data-testid="status">{p.statusMessage}</p>
      <p data-testid="error">{p.errorMessage}</p>
    </div>
  ),
}));

import CommunityValuableActionsPage from "../../../../app/community/[id]/valuable-actions/page";

describe("valuable actions page: cancel pending", () => {
  beforeEach(() => {
    w.write.mockReset().mockResolvedValue("0xabc");
    w.simulate.mockReset().mockResolvedValue({});
    w.waitReceipt.mockReset();
    w.refetch.mockReset();
  });

  it("shows the failure, not the cancelled-on-chain status, when the receipt is reverted", async () => {
    w.waitReceipt.mockResolvedValue({ status: "reverted", logs: [] });
    render(<CommunityValuableActionsPage />);
    await userEvent.click(screen.getByText("cancel"));
    await waitFor(() => expect(screen.getByTestId("error").textContent).not.toBe(""));
    expect(screen.getByTestId("status").textContent).toBe("");
    expect(w.refetch).not.toHaveBeenCalled();
  });

  it("reports the cancellation when the receipt succeeded", async () => {
    w.waitReceipt.mockResolvedValue({ status: "success", logs: [] });
    render(<CommunityValuableActionsPage />);
    await userEvent.click(screen.getByText("cancel"));
    await waitFor(() => expect(screen.getByTestId("status").textContent).not.toBe(""));
    expect(w.refetch).toHaveBeenCalled();
  });
});
