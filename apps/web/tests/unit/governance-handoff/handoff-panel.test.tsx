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

const pc = vi.hoisted(() => ({}));
const acct = vi.hoisted(() => ({ address: "0x00000000000000000000000000000000000000a1" }));
vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "connected", address: acct.address }),
  usePublicClient: () => pc,
  useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));
const ctx = vi.hoisted(() => ({ communityId: 7 }));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ isLoading: false, modules: { accessManager: A(1), membershipToken: A(2), timelock: A(3), governor: A(4) } }),
}));
vi.mock("../../../lib/governance-handoff/chain", () => h);
vi.mock("../../../app/providers", () => ({ useOptionalApiBaseUrl: () => "http://indexer.test" }));
const creator = vi.hoisted(() => ({ value: "0x00000000000000000000000000000000000000a1" as string | null }));
vi.mock("../../../lib/community-overview/community-creator", () => ({ readCommunityCreator: async () => creator.value }));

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
    walletIsRegistryAdmin: false,
    registryAdminCount: 1n,
    timelockAdminExecutionDelay: 0,
    formerAdmin: WALLET,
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

  it("passes the indexer-resolved creator to the chain reader as the former admin", async () => {
    creator.value = "0x00000000000000000000000000000000000000c7";
    h.readHandoffState.mockResolvedValue(chainState());
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    expect(h.readHandoffState.mock.calls[0][1].formerAdmin).toBe("0x00000000000000000000000000000000000000c7");
    creator.value = "0x00000000000000000000000000000000000000a1";
  });

  it("blocks the start after a read error, even with the typed phrase", async () => {
    h.readHandoffState.mockRejectedValue(new Error("rpc down"));
    render(<HandoffPanel communityId={7} />);
    await screen.findByText(/rpc down/);
    expect(screen.queryByTestId("handoff-phase")).toBeNull();
    expect(h.runHandoffStep).not.toHaveBeenCalled();
  });

  it("discards a late read for a previous community and clears the typed confirmation", async () => {
    let resolveOld!: (s: HandoffChainState) => void;
    h.readHandoffState.mockImplementationOnce(() => new Promise((r) => (resolveOld = r)));
    h.readHandoffState.mockResolvedValue(chainState({ totalSupply: 0n, walletBalance: 0n, walletDelegate: ZERO }));
    const { rerender } = render(<HandoffPanel communityId={7} />);
    rerender(<HandoffPanel communityId={8} />);
    await screen.findByTestId("handoff-phase");
    resolveOld(chainState()); // supply 10: would make the new community look ready
    await Promise.resolve();
    await waitFor(() => expect(screen.getAllByTestId("precondition").some((el) => el.getAttribute("data-status") === "fail")).toBe(true));
  });

  it("rebuilds the queue from a fresh read: a retry after a rejected minter cleanup never replays the confirmed mint", async () => {
    const minting = chainState({ totalSupply: 0n, walletBalance: 0n, walletDelegate: ZERO });
    const afterMint = chainState({ totalSupply: 5n * 10n ** 18n, walletBalance: 5n * 10n ** 18n, walletHasMinterRole: true });
    h.readHandoffState.mockResolvedValueOnce(minting).mockResolvedValueOnce(minting).mockResolvedValue(afterMint);
    h.runHandoffStep.mockImplementation(async (step: { id: string }) => {
      if (step.id === "revokeMinterRole" && h.runHandoffStep.mock.calls.filter(([x]) => x.id === "revokeMinterRole").length === 1) throw new Error("user rejected");
      return ["0xh"];
    });
    h.verifyGovernanceHandoff.mockResolvedValue({ passed: true, failed: [], warnings: [] });
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    fireEvent.change(screen.getByRole("textbox", { name: /Cantidad|Amount/ }), { target: { value: "5" } });
    typeConfirmation("MOVE TO GOVERNANCE");
    fireEvent.click(startButton());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/user rejected/));
    fireEvent.click(await screen.findByRole("button", { name: /Retomar|Resume/ }));
    await screen.findByText(/todas las verificaciones pasan|every check passes/);
    const ids = h.runHandoffStep.mock.calls.map(([x]) => x.id);
    expect(ids.filter((id) => id === "mintFounder")).toHaveLength(1);
  });

  it("SHI-337: asks to accept that work offers are not verified, and never reports them as verified", async () => {
    h.readHandoffState.mockResolvedValue(chainState({ workOffers: { status: "absent" } }));
    h.runHandoffStep.mockResolvedValue(["0xh"]);
    h.verifyGovernanceHandoff.mockResolvedValue({ passed: true, failed: [], warnings: [] });
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    expect((startButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /ofertas de trabajo|work offers/i }));
    expect((startButton() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(startButton());
    await screen.findByText(/no se verificaron las ofertas de trabajo|work offers were not verified/i);
    expect(h.runHandoffStep).toHaveBeenCalled();
    expect(screen.queryByText(/todas las verificaciones pasan|every check passes/)).toBeNull();
  });

  it("SHI-337: offers nothing to accept when the setup was interrupted before registering work offers", async () => {
    h.readHandoffState.mockResolvedValue(chainState({ workOffers: { status: "interrupted", address: A(0x56) } }));
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect((startButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it("SHI-337: names each unset arbitrator and starts only after accepting it", async () => {
    h.readHandoffState.mockResolvedValue(chainState({ unsetArbitrators: ["commerce", "workOffers"] }));
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    const warnings = screen.getAllByTestId("precondition").filter((li) => li.getAttribute("data-status") === "warning");
    expect(warnings.map((li) => li.textContent)).toEqual([expect.stringMatching(/tienda|store/i), expect.stringMatching(/ofertas de trabajo|work offers/i)]);
    expect((startButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /árbitro|arbitrator/i }));
    expect((startButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it("SHI-337: an arbitrator found unset later needs a new acceptance, on reload and in the final check", async () => {
    const arbitrators = (...unsetArbitrators: Array<"commerce" | "investment" | "workOffers">) => chainState({ unsetArbitrators });
    h.readHandoffState.mockResolvedValue(arbitrators("commerce"));
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    const box = () => screen.getByRole("checkbox", { name: /árbitro|arbitrator/i }) as HTMLInputElement;
    fireEvent.click(box());
    expect(box().checked).toBe(true);

    h.readHandoffState.mockResolvedValue(arbitrators("commerce", "workOffers"));
    fireEvent.click(screen.getByRole("button", { name: /Volver a leer|Read again/ }));
    await waitFor(() => expect(box().checked).toBe(false));
    expect((startButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(box());
    expect((startButton() as HTMLButtonElement).disabled).toBe(false);

    // The read right before sending finds one more.
    h.readHandoffState.mockResolvedValue(arbitrators("commerce", "workOffers", "investment"));
    fireEvent.click(startButton());
    await waitFor(() => expect(box().checked).toBe(false));
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(true));
    expect(h.runHandoffStep).not.toHaveBeenCalled();
  });

  it("stops sending when the panel unmounts mid-run (old run token invalidated)", async () => {
    h.readHandoffState.mockResolvedValue(chainState());
    let release!: () => void;
    h.runHandoffStep.mockImplementation(() => new Promise<string[]>((resolve) => (release = () => resolve(["0xhash"]))));
    const { unmount } = render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    fireEvent.click(startButton());
    await waitFor(() => expect(h.runHandoffStep).toHaveBeenCalledTimes(1));
    unmount();
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(h.runHandoffStep).toHaveBeenCalledTimes(1);
    expect(h.verifyGovernanceHandoff).not.toHaveBeenCalled();
  });

  it("gives every write the starting chain and a live-run check", async () => {
    h.readHandoffState.mockResolvedValue(chainState());
    h.runHandoffStep.mockResolvedValue(["0xh"]);
    h.verifyGovernanceHandoff.mockResolvedValue({ passed: true, failed: [], warnings: [] });
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    fireEvent.click(startButton());
    await waitFor(() => expect(h.runHandoffStep).toHaveBeenCalled());
    const deps = h.runHandoffStep.mock.calls[0][1];
    expect(deps.chainId).toBe(84532);
    expect(deps.isCurrent()).toBe(true);
  });

  it("aborts the run when the connected wallet changes mid-run", async () => {
    h.readHandoffState.mockResolvedValue(chainState());
    let release!: () => void;
    h.runHandoffStep.mockImplementation(() => new Promise<string[]>((resolve) => (release = () => resolve(["0xhash"]))));
    const { rerender } = render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    fireEvent.click(startButton());
    await waitFor(() => expect(h.runHandoffStep).toHaveBeenCalledTimes(1));
    acct.address = "0x00000000000000000000000000000000000000c3";
    rerender(<HandoffPanel communityId={7} />);
    release();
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
    h.verifyGovernanceHandoff.mockResolvedValue({ passed: true, failed: [], warnings: [] });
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

  it("SHI-349: shows what the final verification could not check, and does not say that every check passes", async () => {
    for (const workOffers of [undefined, { status: "absent" as const }]) {
      h.readHandoffState.mockResolvedValue(workOffers ? chainState({ workOffers }) : chainState());
      h.runHandoffStep.mockResolvedValue(["0xhash"]);
      h.verifyGovernanceHandoff.mockResolvedValue({ passed: true, failed: [], warnings: ["The history could not be read"] });
      const { unmount } = render(<HandoffPanel communityId={7} />);
      await screen.findByTestId("handoff-phase");
      if (workOffers) fireEvent.click(screen.getByRole("checkbox", { name: /ofertas de trabajo|work offers/i }));
      typeConfirmation("MOVE TO GOVERNANCE");
      fireEvent.click(startButton());
      expect(await screen.findByText("The history could not be read")).toBeTruthy();
      expect(screen.queryByText(/verificaciones pasan|checks? pass/)).toBeNull();
      unmount();
    }
  });

  it("reports the failed checks when the final verification does not pass", async () => {
    h.readHandoffState.mockResolvedValue(chainState());
    h.runHandoffStep.mockResolvedValue(["0xhash"]);
    h.verifyGovernanceHandoff.mockResolvedValue({ passed: false, failed: [{ key: "TIMELOCK_GOVERNOR_PROPOSER", label: "x", passed: false, failureReason: "Governor holds Timelock PROPOSER_ROLE: role is missing" }], warnings: [] });
    render(<HandoffPanel communityId={7} />);
    await screen.findByTestId("handoff-phase");
    typeConfirmation("MOVE TO GOVERNANCE");
    fireEvent.click(startButton());
    expect(await screen.findByText(/role is missing/)).toBeTruthy();
    expect(screen.queryByText(/todas las verificaciones pasan|every check passes/)).toBeNull();
  });
});
