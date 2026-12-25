import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const publicClient = {
  readContract: vi.fn(),
  getBlock: vi.fn(),
  simulateContract: vi.fn(),
  waitForTransactionReceipt: vi.fn()
};
const writeContractAsync = vi.fn();
let accountStatus: "connected" | "disconnected" = "connected";

vi.mock("wagmi", () => ({
  usePublicClient: () => publicClient,
  useChainId: () => 84532,
  useWriteContract: () => ({ writeContractAsync }),
  useAccount: () => ({ status: accountStatus, address: "0x00000000000000000000000000000000000000aa" })
}));

import { ProposalExecutionPanel } from "./proposal-execution-panel";

const GOVERNOR = "0x1000000000000000000000000000000000000004" as const;
const envelope = {
  targets: ["0x1111111111111111111111111111111111111111"] as `0x${string}`[],
  values: [0n],
  calldatas: ["0x1234"] as `0x${string}`[],
  descriptionHash: `0x${"ab".repeat(32)}` as `0x${string}`
};

function chain(state: number, eta = 0n, now = 1000n, hashed = 77n) {
  publicClient.readContract.mockImplementation(async ({ functionName }: { functionName: string }) => {
    if (functionName === "state") return state;
    if (functionName === "proposalEta") return eta;
    if (functionName === "hashProposal") return hashed;
    throw new Error(`unexpected ${functionName}`);
  });
  publicClient.getBlock.mockResolvedValue({ timestamp: now });
}

function renderPanel(overrides: Partial<Parameters<typeof ProposalExecutionPanel>[0]> = {}) {
  return render(
    <ProposalExecutionPanel governorAddress={GOVERNOR} onchainProposalId={77n} envelope={envelope} {...overrides} />
  );
}

describe("ProposalExecutionPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    accountStatus = "connected";
    publicClient.simulateContract.mockResolvedValue({ request: { functionName: "queue" } });
    publicClient.waitForTransactionReceipt.mockResolvedValue({ status: "success" });
    writeContractAsync.mockResolvedValue("0xdead");
  });

  it("queues a Succeeded proposal through the Governor after verifying the hash and simulating", async () => {
    chain(4);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Queue" }));
    await waitFor(() => expect(writeContractAsync).toHaveBeenCalledTimes(1));
    const sim = publicClient.simulateContract.mock.calls[0][0];
    expect(sim.address).toBe(GOVERNOR);
    expect(sim.functionName).toBe("queue");
    expect(sim.args).toEqual([envelope.targets, envelope.values, envelope.calldatas, envelope.descriptionHash]);
    expect(await screen.findByText(/Transaction confirmed: 0xdead/)).toBeInTheDocument();
  });

  it("shows the ETA and no Execute button while Queued before the delay", async () => {
    chain(5, 2000n, 1000n);
    renderPanel();
    expect(await screen.findByText(/timestamp 2000/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Execute" })).toBeNull();
  });

  it("offers Execute once the ETA has passed", async () => {
    chain(5, 900n, 1000n);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Execute" }));
    await waitFor(() => expect(publicClient.simulateContract.mock.calls[0][0].functionName).toBe("execute"));
  });

  it("offers no control for an Executed proposal", async () => {
    chain(7);
    renderPanel();
    expect(await screen.findByText(/can no longer be queued or executed/i)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("does not ask the wallet when the actions do not hash to the proposal id", async () => {
    chain(4, 0n, 1000n, 999n);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Queue" }));
    expect(await screen.findByText(/do not match the on-chain proposal id/i)).toBeInTheDocument();
    expect(publicClient.simulateContract).not.toHaveBeenCalled();
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it("does not send when the simulation fails and never reports success", async () => {
    chain(4);
    publicClient.simulateContract.mockRejectedValue(new Error("revert: TimelockUnexpectedOperationState"));
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Queue" }));
    expect(await screen.findByText(/Simulation failed, the transaction was not sent/)).toBeInTheDocument();
    expect(writeContractAsync).not.toHaveBeenCalled();
    expect(screen.queryByText(/Transaction confirmed/)).toBeNull();
  });

  it("fails closed without sending when the envelope is missing", async () => {
    chain(4);
    renderPanel({ envelope: null });
    fireEvent.click(await screen.findByRole("button", { name: "Queue" }));
    expect(await screen.findByText(/missing or inconsistent/i)).toBeInTheDocument();
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it("reports a rejected wallet prompt as an error, not as done", async () => {
    chain(4);
    writeContractAsync.mockRejectedValue(new Error("User rejected the request"));
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Queue" }));
    expect(await screen.findByText(/User rejected the request/)).toBeInTheDocument();
    expect(screen.queryByText(/Transaction confirmed/)).toBeNull();
  });

  it("disables the control without a connected wallet", async () => {
    accountStatus = "disconnected";
    chain(4);
    renderPanel();
    expect(await screen.findByRole("button", { name: "Queue" })).toBeDisabled();
  });

  it("ignores a repeated click while a transaction is pending", async () => {
    chain(4);
    let release: (hash: string) => void = () => {};
    writeContractAsync.mockReturnValue(new Promise((resolve) => (release = resolve)));
    renderPanel();
    const button = await screen.findByRole("button", { name: "Queue" });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    fireEvent.click(button);
    release("0xdead");
    await screen.findByText(/Transaction confirmed/);
    expect(writeContractAsync).toHaveBeenCalledTimes(1);
  });
});
