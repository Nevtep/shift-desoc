import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { VerifierAdminPanel, type VerifierAdminAuthority } from "./verifier-admin-panel";
import type { VerifierRosterItem } from "../../lib/verifiers/roster";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);
const C = "0x" + "c".repeat(40);
const D = "0x" + "d".repeat(40);

const item = (verifier: string, power: string, status: VerifierRosterItem["status"]): VerifierRosterItem => ({
  verifier, power, status, shareBps: 0, banReasonCid: null,
  lastEventName: "x", lastEventTxHash: "0x1", lastEventBlock: "1", updatedAt: "2026-01-01T00:00:00.000Z"
});

const allowed: VerifierAdminAuthority = {
  setVerifierSet: "verified", adjustVerifierPower: "verified", banVerifiers: "verified", unbanVerifier: "verified"
};

function setup(overrides: Partial<React.ComponentProps<typeof VerifierAdminPanel>> = {}) {
  const execute = vi.fn().mockResolvedValue({ txHash: "0xabc" });
  render(
    <VerifierAdminPanel
      roster={[item(A, "100", "ACTIVE"), item(B, "100", "ACTIVE"), item(C, "0", "BANNED")]}
      requiredVerifiers={2}
      authority={allowed}
      chainId={84532}
      execute={execute}
      {...overrides}
    />
  );
  return { execute };
}

const reason = (text = "onboarding") => fireEvent.change(screen.getByLabelText("Reason"), { target: { value: text } });

describe("VerifierAdminPanel row actions", () => {
  it("revokes power through adjustVerifierPower(addr, 0)", async () => {
    const { execute } = setup();
    reason();
    fireEvent.click(within(screen.getByTestId(`verifier-row-${A}`)).getByRole("button", { name: "Revoke power" }));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith({ functionName: "adjustVerifierPower", args: [A, 0n, "onboarding"] })
    );
    expect(await screen.findByText(/Transaction confirmed/)).toBeInTheDocument();
  });

  it("changes power with the typed value", async () => {
    const { execute } = setup();
    reason();
    const row = within(screen.getByTestId(`verifier-row-${B}`));
    fireEvent.change(row.getByLabelText("New power"), { target: { value: "250" } });
    fireEvent.click(row.getByRole("button", { name: "Change power" }));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith({ functionName: "adjustVerifierPower", args: [B, 250n, "onboarding"] })
    );
  });

  it("bans an active verifier and unbans a banned one", async () => {
    const { execute } = setup();
    reason();
    fireEvent.click(within(screen.getByTestId(`verifier-row-${A}`)).getByRole("button", { name: "Ban" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "banVerifiers", args: [[A], "onboarding"] }));
    fireEvent.click(within(screen.getByTestId(`verifier-row-${C}`)).getByRole("button", { name: "Unban" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "unbanVerifier", args: [C, "onboarding"] }));
  });

  it("does not send without a reason", () => {
    const { execute } = setup();
    fireEvent.click(within(screen.getByTestId(`verifier-row-${A}`)).getByRole("button", { name: "Revoke power" }));
    expect(execute).not.toHaveBeenCalled();
    expect(screen.getByText("A reason is required.")).toBeInTheDocument();
  });

  it("shows the revert explanation when the transaction fails", async () => {
    const { execute } = setup({ execute: vi.fn().mockRejectedValue(new Error("execution reverted: Banned verifier")) });
    void execute;
    reason();
    fireEvent.click(within(screen.getByTestId(`verifier-row-${A}`)).getByRole("button", { name: "Revoke power" }));
    expect(await screen.findByText("Banned verifier")).toBeInTheDocument();
  });
});

describe("VerifierAdminPanel disabled states", () => {
  it("disables every action with the reason when the wallet is not authorized", () => {
    setup({ authority: { setVerifierSet: "unauthorized", adjustVerifierPower: "unauthorized", banVerifiers: "unauthorized", unbanVerifier: "unauthorized" } });
    expect(screen.getByRole("button", { name: "Apply changes" })).toBeDisabled();
    expect(within(screen.getByTestId(`verifier-row-${A}`)).getByRole("button", { name: "Revoke power" })).toBeDisabled();
    expect(screen.getAllByText(/connected wallet is not authorized/i).length).toBeGreaterThan(0);
  });

  it("explains an AccessManager execution delay", () => {
    setup({ authority: { setVerifierSet: "delayed", adjustVerifierPower: "delayed", banVerifiers: "delayed", unbanVerifier: "delayed" } });
    expect(screen.getAllByText(/execution delay/i).length).toBeGreaterThan(0);
  });
});

describe("VerifierAdminPanel set editor", () => {
  it("adds pasted addresses, shows the diff and sends setVerifierSet with the current roster kept", async () => {
    const { execute } = setup();
    reason("add D");
    fireEvent.change(screen.getByLabelText("Addresses"), { target: { value: `${D}\n${A}\nnope\n${C}` } });
    fireEvent.change(screen.getByLabelText("Default power"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to set" }));

    // invalid / already a verifier / banned are reported, D is the only one added
    expect(screen.getByText(/nope: not a valid address/i)).toBeInTheDocument();
    expect(screen.getByText(/already a verifier/i)).toBeInTheDocument();
    expect(screen.getByText(/is banned/i)).toBeInTheDocument();

    const diff = screen.getByTestId("verifier-diff");
    expect(within(diff).getByText("Added")).toBeInTheDocument();
    expect(within(diff).getAllByText("Unchanged")).toHaveLength(2);
    expect(within(diff).getByText(/Total power: 200 → 250/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith({
        functionName: "setVerifierSet",
        args: [[A, B, D], [100n, 100n, 50n], "add D"]
      })
    );
  });

  it("requires explicit confirmation naming the addresses before removing a verifier", async () => {
    const { execute } = setup();
    reason("cleanup");
    fireEvent.click(within(screen.getByTestId(`verifier-row-${B}`)).getByRole("button", { name: "Remove from set" }));
    const apply = screen.getByRole("button", { name: "Apply changes" });
    expect(apply).toBeDisabled();
    expect(screen.getByText(new RegExp(`power burned to zero.*${B}`, "i"))).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/I confirm removing/i));
    fireEvent.click(apply);
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith({ functionName: "setVerifierSet", args: [[A], [100n], "cleanup"] })
    );
  });

  it("warns when the result leaves fewer eligible verifiers than the required panel", () => {
    setup({ requiredVerifiers: 3 });
    fireEvent.click(within(screen.getByTestId(`verifier-row-${B}`)).getByRole("button", { name: "Remove from set" }));
    expect(screen.getByText(/leaves 1 eligible verifiers.*up to 3/i)).toBeInTheDocument();
  });
});

describe("VerifierAdminPanel governance-managed mode", () => {
  const denied: VerifierAdminAuthority = {
    setVerifierSet: "unauthorized", adjustVerifierPower: "unauthorized", banVerifiers: "unauthorized", unbanVerifier: "unauthorized"
  };

  it("prefills a governance proposal instead of executing when the wallet cannot call directly", async () => {
    const prepare = vi.fn().mockReturnValue(true);
    const { execute } = setup({ authority: denied, proposal: { available: true, href: "/communities/1/governance/proposals/new?template=module_call", prepare } });
    reason("rotate");
    fireEvent.click(within(screen.getByTestId(`verifier-row-${A}`)).getByRole("button", { name: "Revoke power" }));
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    const [call, summary] = prepare.mock.calls[0];
    expect(call).toEqual({ functionName: "adjustVerifierPower", args: [A, 0n, "rotate"] });
    expect(summary).toContain("Revoke voting power");
    expect(execute).not.toHaveBeenCalled();
    expect(await screen.findByRole("link", { name: "Open the proposal builder" })).toHaveAttribute(
      "href",
      "/communities/1/governance/proposals/new?template=module_call"
    );
  });

  it("labels the full-set action as a proposal and keeps the removal confirmation", () => {
    setup({ authority: denied, proposal: { available: true, href: "/x", prepare: vi.fn() } });
    expect(screen.getByRole("button", { name: "Create governance proposal" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply changes" })).not.toBeInTheDocument();
  });

  it("stays disabled with the authority reason when no governance path exists", () => {
    setup({ authority: denied, proposal: { available: false, href: "/x", prepare: vi.fn() } });
    expect(within(screen.getByTestId(`verifier-row-${A}`)).getByRole("button", { name: "Revoke power" })).toBeDisabled();
  });

  it("still executes directly when the wallet is authorized, even if governance is available", async () => {
    const prepare = vi.fn();
    const { execute } = setup({ proposal: { available: true, href: "/x", prepare } });
    reason();
    fireEvent.click(within(screen.getByTestId(`verifier-row-${A}`)).getByRole("button", { name: "Revoke power" }));
    await waitFor(() => expect(execute).toHaveBeenCalled());
    expect(prepare).not.toHaveBeenCalled();
  });

  it("reports when the draft cannot be stored", async () => {
    const prepare = vi.fn().mockReturnValue(false);
    setup({ authority: denied, proposal: { available: true, href: "/x", prepare } });
    reason();
    fireEvent.click(within(screen.getByTestId(`verifier-row-${A}`)).getByRole("button", { name: "Revoke power" }));
    expect(await screen.findByText(/could not be prepared/i)).toBeInTheDocument();
  });
});

describe("VerifierAdminPanel successive set changes", () => {
  const E = "0x" + "e".repeat(40);

  function mount() {
    const execute = vi.fn().mockResolvedValue({ txHash: "0xabc" });
    const panel = (roster: VerifierRosterItem[]) => (
      <VerifierAdminPanel roster={roster} requiredVerifiers={1} authority={allowed} chainId={84532} execute={execute} />
    );
    const { rerender } = render(panel([item(A, "100", "ACTIVE")]));
    return { execute, refreshRoster: (roster: VerifierRosterItem[]) => rerender(panel(roster)) };
  }

  function addToSet(address: string) {
    fireEvent.change(screen.getByLabelText("Addresses"), { target: { value: address } });
    fireEvent.click(screen.getByRole("button", { name: "Add to set" }));
  }

  async function apply(execute: ReturnType<typeof vi.fn>, calls: number) {
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "r" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    await waitFor(() => expect(execute).toHaveBeenCalledTimes(calls));
    await screen.findByText(/Transaction confirmed/);
    return execute.mock.calls[calls - 1][0].args[0];
  }

  it("does not repeat a verifier the refreshed roster already lists", async () => {
    const { execute, refreshRoster } = mount();
    addToSet(D);
    expect(await apply(execute, 1)).toEqual([A, D]);
    refreshRoster([item(A, "100", "ACTIVE"), item(D, "100", "ACTIVE")]);
    addToSet(E);
    expect(await apply(execute, 2)).toEqual([A, D, E]);
  });

  it("keeps a confirmed verifier in the next change while the roster has not refreshed", async () => {
    const { execute } = mount();
    addToSet(D);
    await apply(execute, 1);
    addToSet(E);
    expect(await apply(execute, 2)).toEqual([A, D, E]);
  });

  it("does not add back a verifier that was revoked after joining", async () => {
    const { execute, refreshRoster } = mount();
    addToSet(D);
    await apply(execute, 1);
    refreshRoster([item(A, "100", "ACTIVE"), item(D, "100", "ACTIVE")]);
    refreshRoster([item(A, "100", "ACTIVE")]);
    addToSet(E);
    expect(await apply(execute, 2)).toEqual([A, E]);
  });

  it("does not add back a verifier revoked before the roster ever showed it as active", async () => {
    const { execute, refreshRoster } = mount();
    addToSet(D);
    await apply(execute, 1);
    refreshRoster([item(A, "100", "ACTIVE"), { ...item(D, "0", "NOT_ELIGIBLE"), lastEventTxHash: "0x2" }]);
    addToSet(E);
    expect(await apply(execute, 2)).toEqual([A, E]);
  });

  it("can add a verifier the roster lists as not eligible from an older event", async () => {
    const { execute, refreshRoster } = mount();
    const roster = () => [item(A, "100", "ACTIVE"), item(D, "0", "NOT_ELIGIBLE")];
    refreshRoster(roster());
    addToSet(D);
    refreshRoster(roster());
    expect(await apply(execute, 1)).toEqual([A, D]);
  });

  it("keeps a verifier that was removed and then added again", async () => {
    const { execute, refreshRoster } = mount();
    refreshRoster([item(A, "100", "ACTIVE"), item(D, "100", "ACTIVE")]);
    fireEvent.click(within(screen.getByTestId(`verifier-row-${D}`)).getByRole("button", { name: "Remove from set" }));
    fireEvent.click(screen.getByRole("checkbox"));
    expect(await apply(execute, 1)).toEqual([A]);
    refreshRoster([item(A, "100", "ACTIVE")]);
    addToSet(D);
    expect(await apply(execute, 2)).toEqual([A, D]);
    refreshRoster([item(A, "100", "ACTIVE"), item(D, "100", "ACTIVE")]);
    addToSet(E);
    expect(await apply(execute, 3)).toEqual([A, D, E]);
  });
});
