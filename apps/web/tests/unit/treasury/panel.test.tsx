import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { getAddress } from "viem";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "disconnected", address: undefined }),
  usePublicClient: () => undefined,
  useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ isLoading: false, modules: { treasuryVault: SAFE, treasuryAdapter: ADAPTER } }),
}));
vi.mock("../../../hooks/useTreasury", () => ({ useTreasury: () => ({ data: null, isLoading: false, isError: true, refetch: vi.fn() }) }));
vi.mock("../../../hooks/useTreasuryActivity", () => ({ useTreasuryActivity: () => ({ data: null, isLoading: false, isError: true, refetch: vi.fn() }) }));
vi.mock("../../../hooks/useTreasuryPolicy", () => ({ useTreasuryPolicy: () => ({ data: null, isLoading: false, isError: true, refetch: vi.fn() }) }));
vi.mock("../../../hooks/useTreasuryCustody", () => ({ useTreasuryCustody: () => ({ data: null, isLoading: false, isError: false, refetch: vi.fn() }) }));
vi.mock("../../../hooks/useTreasuryBalances", () => ({ useTreasuryBalances: () => ({ data: null, isLoading: false, isError: false, refetch: vi.fn() }) }));
vi.mock("../../../hooks/useTreasuryBackingToken", () => ({ useTreasuryBackingToken: () => null }));
vi.mock("../../../hooks/useTreasuryPause", () => ({ useTreasuryPause: () => vi.fn() }));
vi.mock("../../../hooks/useModuleCallAuthority", () => ({ useModuleCallAuthority: () => ({ status: "unavailable", hasDirectWrite: false, isChecking: false }), useCommunityAdminAuthority: () => ({ status: "unavailable", hasDirectWrite: false, isChecking: false }) }));

import { TreasuryPanel } from "../../../components/economy/treasury-panel";

describe("TreasuryPanel", () => {
  it("renders the four sections plus the spend builder, and says unavailable (not zero) when the indexer is down", () => {
    const { container } = render(<TreasuryPanel communityId={4} />);
    for (const name of ["Custody", "Balances", "Limits", "Activity"]) expect(screen.getByRole("heading", { name })).toBeTruthy();
    expect(screen.getByTestId("spend-builder")).toBeTruthy();
    expect(screen.getAllByText(/indexer is not responding/).length).toBeGreaterThanOrEqual(2);
    expect(container.textContent).not.toMatch(/Safe-ready|not a wallet/);
  });

  it("hides the emergency panel from a visitor (no guard facts, no roles)", () => {
    render(<TreasuryPanel communityId={4} />);
    expect(screen.queryByTestId("emergency-panel")).toBeNull();
  });
});
