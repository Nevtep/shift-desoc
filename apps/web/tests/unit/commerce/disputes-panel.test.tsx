import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const BUYER = "0x00000000000000000000000000000000000000a1";
const SELLER = "0x00000000000000000000000000000000000000e5";
const OTHER = "0x00000000000000000000000000000000000000f6";

const state = vi.hoisted(() => ({
  account: { address: "0x00000000000000000000000000000000000000a1" as string | undefined },
  write: vi.fn().mockResolvedValue("0xhash"),
  data: null as unknown,
  receipt: vi.fn(),
  invalidate: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: state.invalidate }) }));

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => state.account,
  useWriteContract: () => ({ writeContractAsync: state.write }),
  usePublicClient: () => ({ waitForTransactionReceipt: state.receipt }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: { commerceDisputes: "0x00000000000000000000000000000000000000d1" } }) }));
vi.mock("../../../hooks/useCommerceDisputes", () => ({ useCommerceDisputes: () => ({ data: state.data, refetch: vi.fn() }) }));
vi.mock("../../../components/commerce/dispute-evidence", () => ({ DisputeEvidence: ({ disputeId }: { disputeId: string }) => <div data-testid={`evidence-${disputeId}`} /> }));
vi.mock("../../../components/admin/module-call-form", () => ({ ModuleCallForm: () => <div /> }));

import { DisputesPanel } from "../../../components/commerce/disputes-panel";
import { getDisputesI18n } from "../../../lib/i18n-commerce-disputes";

const t = getDisputesI18n();
const dispute = (over: Record<string, unknown>) => ({ id: "1", disputeId: "5", disputeType: "marketplace_order", relatedId: "2", buyer: BUYER, seller: SELLER, amount: "100", status: "open", outcome: "none", ...over });
const response = (disputes: unknown[]) => ({ communityId: 1, summary: { open: 1, resolved: 0, cancelled: 0, refunded: 0, paid: 0 }, disputes });

beforeEach(() => {
  state.write.mockReset().mockResolvedValue("0xhash");
  state.account.address = BUYER;
  state.receipt.mockReset().mockResolvedValue({ status: "success" });
  state.invalidate.mockReset();
  vi.useRealTimers();
});

describe("DisputesPanel (arbitrator flow, no jury)", () => {
  it("offers no jury or vote actions and no juror/vote line", () => {
    state.data = response([dispute({})]);
    render(<DisputesPanel communityId={1} />);
    expect(screen.queryByRole("button", { name: /jury|jurado|vote|votar/i })).toBeNull();
    expect(screen.getByTestId("dispute-5").textContent).not.toMatch(/jurors|jurados|votes|votos/i);
  });

  it("lets a party submit evidence and calls submitEvidence(disputeId, uri)", async () => {
    state.data = response([dispute({})]);
    render(<DisputesPanel communityId={1} />);
    fireEvent.change(screen.getByLabelText(t.evidenceURI), { target: { value: "ipfs://proof" } });
    fireEvent.click(screen.getByRole("button", { name: t.submitEvidence }));
    await waitFor(() => expect(state.write).toHaveBeenCalledTimes(1));
    expect(state.write.mock.calls[0][0]).toMatchObject({ functionName: "submitEvidence", args: [5n, "ipfs://proof"] });
  });

  const submit = () => {
    state.data = response([dispute({})]);
    render(<DisputesPanel communityId={1} />);
    fireEvent.change(screen.getByLabelText(t.evidenceURI), { target: { value: "ipfs://proof" } });
    fireEvent.click(screen.getByRole("button", { name: t.submitEvidence }));
  };

  it("refreshes the evidence list after the submission is confirmed, retrying for indexer lag", async () => {
    vi.useFakeTimers();
    submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.receipt).toHaveBeenCalledWith({ hash: "0xhash" });
    await vi.advanceTimersByTimeAsync(600_000);
    const keys = state.invalidate.mock.calls.map((c) => JSON.stringify(c[0].queryKey));
    expect(keys.filter((k) => k === JSON.stringify(["dispute-evidence", 1, "5"]))).toHaveLength(4);
    expect(keys.filter((k) => k === JSON.stringify(["commerce-disputes", 1]))).toHaveLength(4);
  });

  it("reports a reverted submission and refreshes nothing", async () => {
    vi.useFakeTimers();
    state.receipt.mockResolvedValue({ status: "reverted" });
    submit();
    await act(() => vi.advanceTimersByTimeAsync(600_000));
    expect(screen.getByRole("status").textContent).toBe(t.failed);
    expect(state.invalidate).not.toHaveBeenCalled();
  });

  it("shows awaiting_ruling read-only: a note, evidence for parties, nothing else", () => {
    state.data = response([dispute({ status: "awaiting_ruling" })]);
    render(<DisputesPanel communityId={1} />);
    expect(screen.getByTestId("dispute-5")).toHaveTextContent(t.awaitingNote);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([t.submitEvidence]);
  });

  it("shows the evidence of every dispute, including to non-parties and after resolution (SHI-295)", () => {
    state.account.address = OTHER;
    state.data = response([dispute({ status: "resolved" }), dispute({ id: "2", disputeId: "6" })]);
    render(<DisputesPanel communityId={1} />);
    expect(screen.getByTestId("evidence-5")).toBeTruthy();
    expect(screen.getByTestId("evidence-6")).toBeTruthy();
  });

  it("hides the evidence form from non-parties and for resolved disputes", () => {
    state.account.address = OTHER;
    state.data = response([dispute({ status: "awaiting_ruling" })]);
    const { unmount } = render(<DisputesPanel communityId={1} />);
    expect(screen.queryByRole("button", { name: t.submitEvidence })).toBeNull();
    unmount();
    state.account.address = BUYER;
    state.data = response([dispute({ status: "resolved", outcome: "policy" })]);
    render(<DisputesPanel communityId={1} />);
    expect(screen.queryByRole("button", { name: t.submitEvidence })).toBeNull();
    expect(screen.getByTestId("dispute-5")).toHaveTextContent(t.outcome.policy);
  });
});
