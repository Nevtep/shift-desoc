import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const GOV = "0x00000000000000000000000000000000000000c1" as const;
const w = vi.hoisted(() => ({ write: vi.fn(), waitReceipt: vi.fn() }));

const publicClient = {
  readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
    if (functionName === "state") return 4; // Succeeded -> queue
    if (functionName === "proposalEta") return 0n;
    if (functionName === "hashProposal") return 42n;
    throw new Error(functionName);
  }),
  getBlock: vi.fn(async () => ({ timestamp: 1_000n })),
  simulateContract: vi.fn(async () => ({ request: {} })),
  waitForTransactionReceipt: w.waitReceipt,
};

vi.mock("wagmi", () => ({
  usePublicClient: () => publicClient,
  useChainId: () => 84532,
  useAccount: () => ({ address: "0x00000000000000000000000000000000000000a1", status: "connected" }),
  useWriteContract: () => ({ writeContractAsync: w.write }),
}));

import { ProposalExecutionPanel } from "../../../../components/governance/proposal-execution-panel";

const envelope = {
  targets: ["0x0000000000000000000000000000000000000001"],
  values: [0n],
  calldatas: ["0x"],
  descriptionHash: `0x${"11".repeat(32)}`,
} as never;

describe("ProposalExecutionPanel receipts", () => {
  beforeEach(() => {
    w.write.mockReset().mockResolvedValue("0xabc");
    w.waitReceipt.mockReset();
  });

  it("shows an error and does not call onDone when the queue transaction reverted", async () => {
    w.waitReceipt.mockResolvedValue({ status: "reverted", logs: [] });
    const onDone = vi.fn();
    render(<ProposalExecutionPanel governorAddress={GOV} onchainProposalId={42n} envelope={envelope} onDone={onDone} />);
    await userEvent.click(await screen.findByRole("button", { name: /queue|poner en cola/i }));
    await waitFor(() => expect(w.waitReceipt).toHaveBeenCalled());
    expect(await screen.findByText(/reverted/i)).toBeInTheDocument();
    expect(screen.queryByText(/0xabc/)).not.toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("calls onDone when the transaction succeeded", async () => {
    w.waitReceipt.mockResolvedValue({ status: "success", logs: [] });
    const onDone = vi.fn();
    render(<ProposalExecutionPanel governorAddress={GOV} onchainProposalId={42n} envelope={envelope} onDone={onDone} />);
    await userEvent.click(await screen.findByRole("button", { name: /queue|poner en cola/i }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });
});
