import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ surface: { kind: "direct" } as { kind: string; reason?: string }, execute: vi.fn() }));
vi.mock("../../../hooks/useWriteSurface", () => ({
  useWriteSurface: () => ({ surface: state.surface, execute: state.execute }),
}));

import { DirectActionButton } from "../../../components/admin/direct-action-button";
import { getEconomyI18n } from "../../../lib/i18n-economy";

beforeEach(() => {
  state.surface = { kind: "direct" };
  state.execute.mockReset().mockResolvedValue({ txHash: "0xhash" });
});

describe("DirectActionButton", () => {
  it("sends the call with its arguments and native value, then reports the transaction and calls onDone", async () => {
    const onDone = vi.fn();
    render(<DirectActionButton communityId={1} target="0x1" abi={[]} functionName="requestArbitration" args={[2n]} value={5n} label="Take it to the jury" onDone={onDone} />);
    fireEvent.click(screen.getByRole("button", { name: "Take it to the jury" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(state.execute).toHaveBeenCalledWith([2n], expect.objectContaining({ value: 5n, waitForReceipt: true }));
    expect(screen.getByRole("status").textContent).toContain("0xhash");
    expect(screen.getByRole("status").textContent).toContain(getEconomyI18n().common.success);
  });

  it("is disabled when the caller says so or the wallet cannot write", () => {
    const { unmount } = render(<DirectActionButton communityId={1} target="0x1" abi={[]} functionName="closeRound" args={[]} label="Close" disabled />);
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    unmount();
    state.surface = { kind: "disabled", reason: "wallet_disconnected" };
    render(<DirectActionButton communityId={1} target="0x1" abi={[]} functionName="closeRound" args={[]} label="Close" />);
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
  });

  it("shows the failure as an alert", async () => {
    state.execute.mockRejectedValue(new Error("Round still open"));
    render(<DirectActionButton communityId={1} target="0x1" abi={[]} functionName="closeRound" args={[]} label="Close" />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Round still open"));
  });
});
