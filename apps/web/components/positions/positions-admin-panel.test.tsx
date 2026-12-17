import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { toHex } from "viem";

import { PositionsAdminPanel, type PositionsAuthority } from "./positions-admin-panel";
import { roleTypeIdFromLabel } from "../../lib/positions/positions";
import type { PositionApplicationDto, PositionDto, PositionTypeDto } from "../../lib/positions/positions";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);
const ROLE = roleTypeIdFromLabel("moderator");

const type = (active = true): PositionTypeDto => ({ id: `1:${ROLE}`, communityId: 1, roleTypeId: ROLE, points: 25, active });
const application = (appId: string, applicant: string): PositionApplicationDto => ({
  id: `1:${appId}`, communityId: 1, appId, applicant, roleTypeId: ROLE, status: "pending", positionTokenId: null, appliedAt: "2026-01-02T00:00:00.000Z"
});
const position = (tokenId: string, holder: string, status: "assigned" | "closed", roleTokenId: string | null = null): PositionDto => ({
  id: `1:${tokenId}`, communityId: 1, positionTokenId: tokenId, appId: "1", holder, roleTypeId: ROLE, status,
  outcome: status === "closed" ? "SUCCESS" : null, roleTokenId, assignedAt: "2026-01-02T00:00:00.000Z", closedAt: status === "closed" ? "2026-01-05T00:00:00.000Z" : null
});

const allowed: PositionsAuthority = { definePositionType: "verified", setPositionTypeMembershipGrant: "verified", approveApplication: "verified", closePosition: "verified" };
const denied: PositionsAuthority = { definePositionType: "unauthorized", setPositionTypeMembershipGrant: "unauthorized", approveApplication: "unauthorized", closePosition: "unauthorized" };

function setup(overrides: Partial<React.ComponentProps<typeof PositionsAdminPanel>> = {}) {
  const execute = vi.fn().mockResolvedValue({ txHash: "0xabc" });
  render(
    <PositionsAdminPanel
      types={[type()]}
      applications={[application("4", B)]}
      positions={[position("9", A, "assigned"), position("10", B, "closed", "21")]}
      authority={allowed}
      chainId={84532}
      execute={execute}
      {...overrides}
    />
  );
  return { execute };
}

describe("PositionsAdminPanel", () => {
  it("defines a position type", async () => {
    const { execute } = setup();
    fireEvent.change(screen.getByLabelText("Position name"), { target: { value: "curator" } });
    fireEvent.change(screen.getByLabelText("Points"), { target: { value: "40" } });
    fireEvent.click(screen.getByRole("button", { name: "Define position type" }));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith({ functionName: "definePositionType", args: [roleTypeIdFromLabel("curator"), 40, true] })
    );
    expect(await screen.findByText(/Transaction confirmed/)).toBeInTheDocument();
  });

  it("toggles activation by re-defining with the same points", async () => {
    const { execute } = setup();
    fireEvent.click(within(screen.getByTestId(`type-${ROLE}`)).getByRole("button", { name: "Deactivate" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "definePositionType", args: [ROLE, 25, false] }));
  });

  it("sets the membership grant of a position type in whole tokens", async () => {
    const { execute } = setup();
    fireEvent.change(screen.getByLabelText(`membership-grant-${ROLE}`), { target: { value: "2.5" } });
    fireEvent.click(within(screen.getByTestId(`type-${ROLE}`)).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith({ functionName: "setPositionTypeMembershipGrant", args: [ROLE, 2_500_000_000_000_000_000n] })
    );
  });

  it("assigns by approving a pending application", async () => {
    const { execute } = setup();
    fireEvent.click(within(screen.getByTestId("application-4")).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "approveApplication", args: [4n, "0x"] }));
  });

  it("closes an assigned position with the chosen outcome and evidence", async () => {
    const { execute } = setup();
    fireEvent.change(screen.getByLabelText("Outcome"), { target: { value: "NEGATIVE" } });
    fireEvent.change(screen.getByLabelText("Closing evidence"), { target: { value: "no show" } });
    fireEvent.click(within(screen.getByTestId("position-9")).getByRole("button", { name: "Close position" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "closePosition", args: [9n, 2, toHex("no show")] }));
  });

  it("shows POSITION and derived ROLE SBT records and hides close on closed positions", () => {
    setup();
    expect(within(screen.getByTestId("position-9")).getByText(/POSITION SBT #9/)).toBeInTheDocument();
    const closed = screen.getByTestId("position-10");
    expect(within(closed).getByText(/ROLE SBT #21/)).toBeInTheDocument();
    expect(within(closed).queryByRole("button", { name: "Close position" })).not.toBeInTheDocument();
  });

  it("explains the missing revenue router instead of failing silently", async () => {
    const execute = vi.fn().mockRejectedValue({ shortMessage: "execution reverted: RevenueRouter not set" });
    setup({ execute });
    fireEvent.click(within(screen.getByTestId("application-4")).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(/no Revenue Router configured/)).toBeInTheDocument();
  });

  it("disables actions with the authority reason when there is no direct or governance path", () => {
    setup({ authority: denied });
    expect(screen.getByRole("button", { name: "Define position type" })).toBeDisabled();
    expect(within(screen.getByTestId("application-4")).getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getAllByText(/not authorized for this action/).length).toBeGreaterThan(0);
  });

  it("prepares a governance proposal instead of executing when the wallet cannot call directly", async () => {
    const prepare = vi.fn().mockReturnValue(true);
    const { execute } = setup({ authority: denied, proposal: { available: true, href: "/communities/1/governance/proposals/new?template=module_call", prepare } });
    fireEvent.click(within(screen.getByTestId("application-4")).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    expect(prepare.mock.calls[0][0]).toEqual({ functionName: "approveApplication", args: [4n, "0x"] });
    expect(prepare.mock.calls[0][1]).toContain("application #4");
    expect(execute).not.toHaveBeenCalled();
    expect(await screen.findByRole("link", { name: "Open the proposal builder" })).toBeInTheDocument();
  });

  it("shows empty states", () => {
    setup({ types: [], applications: [], positions: [] });
    expect(screen.getByText("No position types defined yet.")).toBeInTheDocument();
    expect(screen.getByText("No pending applications.")).toBeInTheDocument();
    expect(screen.getByText("No positions assigned yet.")).toBeInTheDocument();
  });
});
