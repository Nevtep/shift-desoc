import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HandoffChainState } from "../../../lib/governance-handoff/plan";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const WALLET = A(0xa1);
const ZERO = A(0);

const h = vi.hoisted(() => ({
  readHandoffState: vi.fn(),
  runHandoffStep: vi.fn(),
  verifyGovernanceHandoff: vi.fn(),
}));

const acct = vi.hoisted(() => ({ address: "0x00000000000000000000000000000000000000a1" }));
vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "connected", address: acct.address }),
  usePublicClient: () => ({}),
  useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ isLoading: false, modules: { accessManager: A(1), membershipToken: A(2), timelock: A(3), governor: A(4) } }),
}));
vi.mock("../../../lib/governance-handoff/chain", () => h);

import { HandoffPanel } from "../../../components/governance-handoff/handoff-panel";

function chainState(overrides: Partial<HandoffChainState> = {}): HandoffChainState {
  return {
    communityId: 7,
    wallet: WALLET,
    addresses: { accessManager: A(1), membershipToken: A(2), timelock: A(3), governor: A(4), communityRegistry: A(5) },
    walletHasAdmin: true,
    timelockHasAdmin: false,
    walletHasMinterRole: false,
    walletHasApproverRole: false,
    totalSupply: 10n,
    walletBalance: 10n,
    walletDelegate: WALLET,
    governorTimelockRoles: { proposer: true, executor: true, canceller: true },
    walletTimelockAdmin: false,
    timelockIsRegistryAdmin: true,
    wiringChecks: [],
    ...overrides,
  };
}

const startButton = () => screen.getByRole("button", { name: /Mover a gobernanza|Move to governance/ });
const typeConfirmation = (value: string) => fireEvent.change(screen.getByRole("textbox", { name: /escribí exactamente|type exactly/ }), { target: { value } });

describe("HandoffPanel", () => {
  beforeEach(() => {
    h.readHandoffState.mockReset();
    h.runHandoffStep.mockReset();
    h.verifyGovernanceHandoff.mockReset();
    acct.address = "0x00000000000000000000000000000000000000a1";
  });

  it("aborts the run when the connected wallet changes mid-run", async () => {
    h.readHandoffState.mockResolvedValue(chainState());
    h.runHandoffStep.mockImplementation(async () => {
      acct.address = "0x00000000000000000000000000000000000000c3";
      return ["0xhash"];
    });
    const { rerender } = render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    fireEvent.click(startButton());
    await waitFor(() => expect(h.runHandoffStep).toHaveBeenCalledTimes(1));
    rerender(<HandoffPanel communityId={7} />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/cambió|changed/));
    expect(h.runHandoffStep).toHaveBeenCalledTimes(1);
    expect(h.verifyGovernanceHandoff).not.toHaveBeenCalled();
  });

  it("refuses (disabled, nothing sent) when totalSupply is 0 and no mint amount is given, even with the typed phrase", async () => {
    h.readHandoffState.mockResolvedValue(chainState({ totalSupply: 0n, walletBalance: 0n, walletDelegate: ZERO }));
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    expect(startButton()).toBeDisabled();
    expect(screen.getAllByTestId("precondition").some((el) => el.getAttribute("data-status") === "fail")).toBe(true);
    expect(h.runHandoffStep).not.toHaveBeenCalled();
  });

  it("refuses on a failed wiring check and shows its reason", async () => {
    h.readHandoffState.mockResolvedValue(
      chainState({ wiringChecks: [{ key: "ROLE_RR_DISTRIBUTOR", label: "x", passed: false, failureReason: "Marketplace missing REVENUE_ROUTER_DISTRIBUTOR_ROLE" }] }),
    );
    render(<HandoffPanel communityId={7} />);
    expect(await screen.findByText(/Marketplace missing REVENUE_ROUTER_DISTRIBUTOR_ROLE/)).toBeTruthy();
    typeConfirmation("MOVE TO GOVERNANCE");
    expect(startButton()).toBeDisabled();
  });

  it("requires the exact typed phrase before enabling the action", async () => {
    h.readHandoffState.mockResolvedValue(chainState());
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    expect(startButton()).toBeDisabled();
    typeConfirmation("move to governance");
    expect(startButton()).toBeDisabled();
    typeConfirmation("MOVE TO GOVERNANCE");
    expect(startButton()).toBeEnabled();
  });

  it("runs the remaining steps in order, shows progress, then verifies governance_managed", async () => {
    h.readHandoffState.mockResolvedValue(chainState());
    h.runHandoffStep.mockImplementation(async (step: { id: string }) => [`0x${step.id}`]);
    h.verifyGovernanceHandoff.mockResolvedValue({ passed: true, failed: [] });
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    fireEvent.click(startButton());
    await screen.findByText(/todas las verificaciones pasan|every check passes/);
    expect(h.runHandoffStep.mock.calls.map(([step]) => step.id)).toEqual(["grantAdminToTimelock", "revokeWalletAdmin"]);
    expect(h.verifyGovernanceHandoff).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId("handoff-step").every((el) => el.getAttribute("data-status") === "done")).toBe(true);
  });

  it("stops at the first failing step, marks it failed and never verifies or runs the next ones", async () => {
    h.readHandoffState.mockResolvedValue(chainState());
    h.runHandoffStep.mockRejectedValueOnce(new Error("AccessManagerUnauthorizedAccount"));
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    fireEvent.click(startButton());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/AccessManagerUnauthorizedAccount/));
    expect(h.runHandoffStep).toHaveBeenCalledTimes(1);
    expect(h.verifyGovernanceHandoff).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("handoff-step")[0].getAttribute("data-status")).toBe("failed");
  });

  it("reports the failed checks when the final verification does not pass", async () => {
    h.readHandoffState.mockResolvedValue(chainState());
    h.runHandoffStep.mockResolvedValue(["0xhash"]);
    h.verifyGovernanceHandoff.mockResolvedValue({ passed: false, failed: [{ key: "TIMELOCK_GOVERNOR_PROPOSER", label: "x", passed: false, failureReason: "Governor holds Timelock PROPOSER_ROLE: role is missing" }] });
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    fireEvent.click(startButton());
    expect(await screen.findByText(/role is missing/)).toBeTruthy();
    expect(screen.queryByText(/todas las verificaciones pasan|every check passes/)).toBeNull();
  });
});
