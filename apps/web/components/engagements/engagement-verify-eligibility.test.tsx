import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ChainEngagement } from "../../lib/engagements/chain-state";

const WALLET = "0x" + "1".repeat(40);
const OTHER = "0x" + "2".repeat(40);

const state = vi.hoisted(() => ({
  account: { status: "connected", address: "" as string | undefined },
  chain: null as ChainEngagement | null,
  chainError: false,
  voted: { data: false as boolean | undefined, isError: false },
  write: vi.fn()
}));

vi.mock("wagmi", () => ({
  useAccount: () => state.account,
  useChainId: () => 84532,
  useWriteContract: () => ({ writeContractAsync: state.write, isPending: false, error: null }),
  useReadContract: () => state.voted,
  usePublicClient: () => undefined
}));
vi.mock("../../hooks/useEngagementChainState", () => ({
  useEngagementChainState: () => ({ chain: state.chain, isLoading: false, isError: state.chainError })
}));
vi.mock("../../hooks/useCommunityModules", () => ({
  COMMUNITY_MODULE_ABIS: { engagements: [] },
  useCommunityModules: () => ({ modules: { engagementsManager: "0x" + "9".repeat(40) } })
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../ui/toaster", () => ({ useToast: () => ({ push: vi.fn() }) }));

import { VerifyEngagementForm } from "./engagement-detail";

const chain = (over: Partial<ChainEngagement> = {}): ChainEngagement => ({
  valuableActionId: 1,
  participant: OTHER,
  evidenceCid: "cid",
  status: "PENDING",
  createdAt: new Date(Date.now() - 3_600_000),
  verifyDeadline: new Date(Date.now() + 3_600_000),
  jurors: [WALLET],
  approvals: 0,
  rejections: 0,
  resolved: false,
  ...over
});

const submit = () => screen.getByRole("button", { name: /Submit verification/i });

beforeEach(() => {
  state.account = { status: "connected", address: WALLET };
  state.chain = chain();
  state.chainError = false;
  state.voted = { data: false, isError: false };
  state.write.mockReset().mockResolvedValue("0xhash");
});

describe("VerifyEngagementForm wallet check against the contract", () => {
  it("enables voting for an assigned juror who has not voted and sends verify", async () => {
    render(<VerifyEngagementForm engagementId={7} communityId={3} engagementStatus="PENDING" />);
    expect(submit()).toBeEnabled();
    fireEvent.click(submit());
    expect(state.write).toHaveBeenCalledWith(expect.objectContaining({ functionName: "verify", args: [7n, true] }));
  });

  it.each([
    ["the participant", () => (state.chain = chain({ participant: WALLET })), /you submitted this engagement/i],
    ["a wallet not on the panel", () => (state.chain = chain({ jurors: [OTHER] })), /not assigned as a juror/i],
    ["a juror that already voted", () => (state.voted = { data: true, isError: false }), /already voted/i],
    ["an engagement past its deadline", () => (state.chain = chain({ verifyDeadline: new Date(Date.now() - 1000) })), /verification window has ended/i],
    ["a resolved engagement", () => (state.chain = chain({ resolved: true, status: "APPROVED" })), /no longer pending/i]
  ])("blocks %s with its own message and never writes", (_name, arrange, message) => {
    arrange();
    render(<VerifyEngagementForm engagementId={7} communityId={3} engagementStatus="PENDING" />);
    expect(submit()).toBeDisabled();
    expect(screen.getByText(message)).toBeInTheDocument();
    fireEvent.submit(submit().closest("form")!);
    expect(state.write).not.toHaveBeenCalled();
  });

  it("says the check could not be done when the chain read fails, and does not claim the wallet is allowed", () => {
    state.chain = null;
    state.chainError = true;
    render(<VerifyEngagementForm engagementId={7} communityId={3} engagementStatus="PENDING" />);
    expect(submit()).toBeDisabled();
    expect(screen.getByText(/on-chain check could not be done/i)).toBeInTheDocument();
  });

  it("does not offer voting when the indexer already shows a resolved engagement", () => {
    render(<VerifyEngagementForm engagementId={7} communityId={3} engagementStatus="APPROVED" />);
    expect(submit()).toBeDisabled();
    expect(screen.getByText(/no longer pending/i)).toBeInTheDocument();
  });

  it("asks to connect a wallet when disconnected", () => {
    state.account = { status: "disconnected", address: undefined };
    render(<VerifyEngagementForm engagementId={7} communityId={3} engagementStatus="PENDING" />);
    expect(submit()).toBeDisabled();
    expect(screen.getByText(/connect a wallet to verify/i)).toBeInTheDocument();
  });
});
