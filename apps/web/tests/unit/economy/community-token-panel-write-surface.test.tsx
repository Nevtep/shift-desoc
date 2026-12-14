import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const TOKEN = "0x00000000000000000000000000000000000000c1";
const AM = "0x00000000000000000000000000000000000000a2";
const onchain = vi.hoisted(() => ({
  value: {
    status: "ready" as const,
    state: { decimals: 18, symbol: "CT", totalSupply: 5_000_000_000_000_000_000n, maxSupply: 10_000_000_000_000_000_000n, paused: true, treasury: "0xTreasury", redemptionFeeBps: 100n, usdc: "0x00000000000000000000000000000000000000d3", reserve: 6_000_000_000_000_000_000n },
  },
}));

vi.mock("wagmi", () => ({ useChainId: () => 84532 }));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ isLoading: false, modules: { communityToken: TOKEN, accessManager: AM } }),
}));
vi.mock("../../../hooks/useCommunityTokenData", () => ({
  useCommunityTokenData: () => ({ data: null, isLoading: false, isError: false, refetch: vi.fn() }),
  useCommunityTokenOnchain: () => onchain.value,
}));
vi.mock("../../../components/admin/module-call-form", () => ({
  ModuleCallForm: (props: { functionName: string; targetId?: string }) => (
    <div data-testid={`form-${props.functionName}`} data-target-id={props.targetId} />
  ),
}));

import { CommunityTokenPanel } from "../../../components/economy/community-token-panel";
import { getEconomyI18n } from "../../../lib/i18n-economy";

const t = getEconomyI18n().token;

describe("CommunityTokenPanel (always backed 1:1 by USDC)", () => {
  it("routes every token admin form through the communityToken proposal target", () => {
    render(<CommunityTokenPanel communityId={1} />);
    for (const fn of ["pause", "unpause", "mintTo", "setTreasury", "setMaxSupply"]) {
      expect(screen.getByTestId(`form-${fn}`).getAttribute("data-target-id")).toBe("communityToken");
    }
  });

  it("has no unbacked mode, treasury withdrawal or emergency withdrawal left", () => {
    render(<CommunityTokenPanel communityId={1} />);
    for (const fn of ["withdrawFromTreasury", "depositToTreasury", "requestEmergencyWithdrawal", "executeEmergencyWithdrawal"]) {
      expect(screen.queryByTestId(`form-${fn}`)).toBeNull();
    }
    expect(screen.queryByTestId("backed-only-note")).toBeNull();
    expect(screen.queryByTestId("emergency-withdrawal")).toBeNull();
    expect(screen.queryByTestId("token-mode")).toBeNull();
  });

  it("states the 1:1 USDC backing and formats amounts with the on-chain decimals (18 here, not 6)", () => {
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.getByTestId("token-backed").textContent).toContain(t.backed);
    expect(screen.getByTestId("token-supply").textContent).toContain("5");
    expect(screen.getByTestId("token-supply").textContent).not.toContain("5000000000000000000");
    expect(screen.getByTestId("token-reserve").textContent).toContain("6");
  });

  it("shows the pause state with its reason in text", () => {
    render(<CommunityTokenPanel communityId={1} />);
    expect(screen.getByTestId("token-paused").textContent).toContain(t.pausedReason);
  });
});
