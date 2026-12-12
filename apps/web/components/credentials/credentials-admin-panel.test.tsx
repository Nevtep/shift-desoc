import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { toHex } from "viem";

import { CredentialsAdminPanel, type CredentialsAuthority } from "./credentials-admin-panel";
import { courseIdFromLabel } from "../../lib/credentials/credentials";
import type { CourseDto, CredentialDto } from "../../lib/credentials/credentials";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);
const V = "0x" + "c".repeat(40);
const COURSE = courseIdFromLabel("solidity-101");

const course = (active = true): CourseDto => ({ id: `1:${COURSE}`, communityId: 1, courseId: COURSE, verifier: V, active });
const credential = (tokenId: string, holder: string, status: "issued" | "revoked", reason: string | null = null): CredentialDto => ({
  id: `1:${tokenId}`, communityId: 1, tokenId, appId: "1", courseId: COURSE, holder, status,
  issuedAt: "2026-01-02T00:00:00.000Z", issuedTxHash: "0x1", revokedAt: status === "revoked" ? "2026-01-03T00:00:00.000Z" : null,
  revokedTxHash: null, revocationReason: reason
});

const allowed: CredentialsAuthority = {
  grantCredential: "verified", revokeCredential: "verified", defineCourse: "verified", setCourseActive: "verified"
};
const denied: CredentialsAuthority = {
  grantCredential: "unauthorized", revokeCredential: "unauthorized", defineCourse: "unauthorized", setCourseActive: "unauthorized"
};

function setup(overrides: Partial<React.ComponentProps<typeof CredentialsAdminPanel>> = {}) {
  const execute = vi.fn().mockResolvedValue({ txHash: "0xabc" });
  render(
    <CredentialsAdminPanel
      courses={[course()]}
      credentials={[credential("9", A, "issued"), credential("10", B, "revoked", "fraud")]}
      authority={allowed}
      chainId={84532}
      execute={execute}
      {...overrides}
    />
  );
  return { execute };
}

describe("CredentialsAdminPanel", () => {
  it("issues a credential through grantCredential", async () => {
    const { execute } = setup();
    fireEvent.change(screen.getByLabelText("Holder wallet"), { target: { value: B } });
    fireEvent.click(screen.getByRole("button", { name: "Issue credential" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "grantCredential", args: [COURSE, B] }));
    expect(await screen.findByText(/Transaction confirmed/)).toBeInTheDocument();
  });

  it("shows revert text instead of crashing when the call fails", async () => {
    const execute = vi.fn().mockRejectedValue({ shortMessage: "execution reverted: Credential already issued" });
    setup({ execute });
    fireEvent.change(screen.getByLabelText("Holder wallet"), { target: { value: B } });
    fireEvent.click(screen.getByRole("button", { name: "Issue credential" }));
    expect(await screen.findByText(/already holds this credential/)).toBeInTheDocument();
  });

  it("revokes a credential with the typed reason as bytes and requires a reason", async () => {
    const { execute } = setup();
    const row = screen.getByTestId("credential-9");
    fireEvent.click(within(row).getByRole("button", { name: "Revoke" }));
    expect(await screen.findByText("Enter the revocation reason.")).toBeInTheDocument();
    expect(execute).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Revocation reason"), { target: { value: "left" } });
    fireEvent.click(within(row).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "revokeCredential", args: [9n, COURSE, toHex("left")] }));
  });

  it("lists revoked credentials with their reason and no revoke button", () => {
    setup();
    const row = screen.getByTestId("credential-10");
    expect(within(row).getByText(/· Revoked/)).toBeInTheDocument();
    expect(within(row).getByText(/fraud/)).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "Revoke" })).not.toBeInTheDocument();
  });

  it("shows the CREDENTIAL SBT record per holder and filters by wallet", () => {
    setup();
    expect(within(screen.getByTestId("credential-9")).getByText(/CREDENTIAL SBT #9/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter by wallet"), { target: { value: B.slice(0, 10) } });
    expect(screen.queryByTestId("credential-9")).not.toBeInTheDocument();
    expect(screen.getByTestId("credential-10")).toBeInTheDocument();
  });

  it("defines a credential type and toggles activation", async () => {
    const { execute } = setup();
    fireEvent.change(screen.getByLabelText("Credential type name"), { target: { value: "rust-201" } });
    fireEvent.change(screen.getByLabelText("Verifier wallet"), { target: { value: V } });
    fireEvent.click(screen.getByRole("button", { name: "Define credential type" }));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith({ functionName: "defineCourse", args: [courseIdFromLabel("rust-201"), V, true] })
    );
    fireEvent.click(within(screen.getByTestId(`course-${COURSE}`)).getByRole("button", { name: "Deactivate" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "setCourseActive", args: [COURSE, false] }));
  });

  it("disables actions with the authority reason when the wallet cannot call and there is no governance path", () => {
    setup({ authority: denied });
    expect(screen.getByRole("button", { name: "Issue credential" })).toBeDisabled();
    expect(within(screen.getByTestId("credential-9")).getByRole("button", { name: "Revoke" })).toBeDisabled();
    expect(screen.getAllByText(/not authorized for this action/).length).toBeGreaterThan(0);
  });

  it("prepares a governance proposal instead of executing when the wallet cannot call directly", async () => {
    const prepare = vi.fn().mockReturnValue(true);
    const { execute } = setup({ authority: denied, proposal: { available: true, href: "/communities/1/governance/proposals/new?template=module_call", prepare } });
    fireEvent.change(screen.getByLabelText("Holder wallet"), { target: { value: B } });
    fireEvent.click(screen.getByRole("button", { name: "Issue credential" }));
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    expect(prepare.mock.calls[0][0]).toEqual({ functionName: "grantCredential", args: [COURSE, B] });
    expect(prepare.mock.calls[0][1]).toContain("Issue credential solidity-101");
    expect(execute).not.toHaveBeenCalled();
    expect(await screen.findByRole("link", { name: "Open the proposal builder" })).toBeInTheDocument();
  });

  it("shows an empty state", () => {
    setup({ courses: [], credentials: [] });
    expect(screen.getByText("No credential types defined yet.")).toBeInTheDocument();
    expect(screen.getByText("No credentials have been issued yet.")).toBeInTheDocument();
  });
});
