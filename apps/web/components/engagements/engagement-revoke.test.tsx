import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { EngagementRevokePanel } from "./engagement-revoke";

function setup(over: Partial<React.ComponentProps<typeof EngagementRevokePanel>> = {}) {
  const execute = vi.fn().mockResolvedValue({ txHash: "0xabc" });
  render(<EngagementRevokePanel engagementId={7} status="APPROVED" authority={{ revoke: "verified" }} chainId={84532} execute={execute} {...over} />);
  return { execute };
}

describe("EngagementRevokePanel", () => {
  it("renders nothing for engagements that are not approved", () => {
    setup({ status: "PENDING" });
    expect(screen.queryByRole("button", { name: "Revoke engagement" })).not.toBeInTheDocument();
  });

  it("requires explicit confirmation before sending", async () => {
    const { execute } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Revoke engagement" }));
    expect(execute).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Confirm revoke" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "revoke", args: [7n] }));
    expect(await screen.findByText(/Transaction confirmed/)).toBeInTheDocument();
  });

  it("shows a readable reason when the call reverts", async () => {
    const execute = vi.fn().mockRejectedValue({ shortMessage: "execution reverted: Action type is not revocable" });
    setup({ execute });
    fireEvent.click(screen.getByRole("button", { name: "Revoke engagement" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm revoke" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/not revocable/i);
  });

  it("is disabled with the authority reason when the wallet cannot call", () => {
    setup({ authority: { revoke: "unauthorized" } });
    expect(screen.getByRole("button", { name: "Revoke engagement" })).toBeDisabled();
    expect(screen.getByText(/not authorized for this action/)).toBeInTheDocument();
  });

  it("prepares a governance proposal draft when the wallet cannot call directly", async () => {
    const prepare = vi.fn().mockReturnValue(true);
    const { execute } = setup({ authority: { revoke: "unauthorized" }, proposal: { available: true, href: "/p", prepare } });
    fireEvent.click(screen.getByRole("button", { name: "Create governance proposal" }));
    await waitFor(() => expect(prepare).toHaveBeenCalledWith({ functionName: "revoke", args: [7n] }, expect.stringContaining("engagement #7")));
    expect(execute).not.toHaveBeenCalled();
    expect(await screen.findByRole("link", { name: "Open the proposal builder" })).toHaveAttribute("href", "/p");
  });
});
