import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const PC = "0x4444444444444444444444444444444444444444";
const state = { authority: "verified" as "verified" | "unavailable" | "unknown" | "governance_required", connected: true };

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: state.connected ? "connected" : "disconnected", address: "0x00000000000000000000000000000000000000a1" }),
  usePublicClient: () => null,
  useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ isLoading: false, modules: { paramController: PC, accessManager: PC } }),
}));
vi.mock("../../../hooks/useModuleCallAuthority", () => ({
  useModuleCallAuthority: () => ({ status: state.authority, hasDirectWrite: state.authority === "verified", isChecking: false }),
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
        governance: { debateWindow: "172800", voteWindow: "259200", executionDelay: "86400" },
        eligibility: { minSeniority: "0", minSBTs: "0", proposalThreshold: "0" },
        revenue: { minTreasuryBps: "1000", minPositionsBps: "1000", spilloverTarget: "0", spilloverSplitBpsToTreasury: "0" },
        cohort: { maxActiveCohorts: "3", priorityScheme: "0" },
        verifier: { verifierPanelSize: "3", verifierMin: "2", maxPanelsPerEpoch: "5", useVPTWeighting: "true", maxWeightPerVerifier: "100", cooldownAfterFraud: "600" },
      },
    }),
  };
});

import { ParamsPanel } from "../../../components/params/params-panel";

describe("ParamsPanel", () => {
  beforeEach(() => {
    state.authority = "verified";
    state.connected = true;
  });

  it("renders every group with current values", () => {
    render(<ParamsPanel communityId={1} />);
    for (const id of ["governance", "eligibility", "revenue", "cohort", "verifier"]) {
      expect(screen.getByTestId(`param-group-${id}`)).toBeInTheDocument();
    }
    expect(screen.getAllByDisplayValue("172800").length).toBeGreaterThan(0);
  });

  it("shows admin mode when the wallet can write directly", () => {
    render(<ParamsPanel communityId={1} />);
    expect(screen.getByTestId("authority-mode").textContent).toMatch(/Administrada|Admin-managed/);
  });

  it("shows governance mode truthfully when no direct permission", () => {
    state.authority = "governance_required";
    render(<ParamsPanel communityId={1} />);
    expect(screen.getByTestId("authority-mode").textContent).toMatch(/Gobernanza|Governance-managed/);
  });

  it("fails closed to authority_not_resolved when unreadable", () => {
    state.authority = "unavailable";
    render(<ParamsPanel communityId={1} />);
    expect(screen.getByTestId("authority-mode").textContent).toMatch(/authority_not_resolved/);
  });
});
