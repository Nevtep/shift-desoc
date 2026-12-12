import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "0x00000000000000000000000000000000000000a1";
const OTHER = "0x00000000000000000000000000000000000000b2";
const simulate = vi.fn();
const write = vi.fn();

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "connected", address: ME }),
  usePublicClient: () => ({ simulateContract: simulate }),
  useWriteContract: () => ({ writeContractAsync: write }),
}));

import { RoleChangeForm } from "../../../components/roles/role-change-form";

const AM = "0x3333333333333333333333333333333333333333";

describe("RoleChangeForm", () => {
  beforeEach(() => {
    simulate.mockReset();
    write.mockReset();
  });

  it("blocks revoking the last ADMIN without sending anything", () => {
    render(
      <RoleChangeForm communityId={1} source="access" action="revoke" accessManager={AM} context={{ adminHolders: [ME], protectedAccounts: [ME] }} initial={{ roleKey: "0", account: ME }} />
    );
    expect(screen.getByRole("alert").textContent).toMatch(/último ADMIN|last ADMIN/);
    expect(screen.getByRole("button", { name: /Revocar|Revoke/ })).toBeDisabled();
  });

  it("simulates first and writes the simulated request", async () => {
    simulate.mockResolvedValue({ request: { functionName: "grantRole" } });
    write.mockResolvedValue("0xhash");
    render(
      <RoleChangeForm communityId={1} source="access" action="grant" accessManager={AM} context={{ adminHolders: [ME, OTHER], protectedAccounts: [] }} initial={{ roleKey: "16", account: OTHER }} />
    );
    fireEvent.click(screen.getByRole("button", { name: /Otorgar|Grant/ }));
    await waitFor(() => expect(write).toHaveBeenCalledWith({ functionName: "grantRole" }));
    expect(simulate.mock.calls[0][0]).toMatchObject({ functionName: "grantRole", args: [16n, OTHER, 0] });
    expect(simulate.mock.calls[0][0]).not.toHaveProperty("gas");
  });

  it("falls back to the governance path when the simulation reverts", async () => {
    simulate.mockRejectedValue(new Error("AccessManagerUnauthorizedAccount"));
    render(
      <RoleChangeForm communityId={1} source="access" action="grant" accessManager={AM} context={{ adminHolders: [ME, OTHER], protectedAccounts: [] }} initial={{ roleKey: "16", account: OTHER }} />
    );
    fireEvent.click(screen.getByRole("button", { name: /Otorgar|Grant/ }));
    await waitFor(() => expect(screen.getByTestId("governance-fallback")).toBeInTheDocument());
    expect(write).not.toHaveBeenCalled();
  });

  it("requires explicit confirmation to remove ADMIN from a protected account", async () => {
    render(
      <RoleChangeForm communityId={1} source="access" action="revoke" accessManager={AM} context={{ adminHolders: [ME, OTHER], protectedAccounts: [OTHER] }} initial={{ roleKey: "0", account: OTHER }} />
    );
    fireEvent.click(screen.getByRole("button", { name: /Revocar|Revoke/ }));
    expect(simulate).not.toHaveBeenCalled();
    expect(await screen.findByRole("status")).toBeInTheDocument();
  });
});
