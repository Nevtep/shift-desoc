import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "0x00000000000000000000000000000000000000a1";
const OTHER = "0x00000000000000000000000000000000000000b2";
const TIMELOCK = "0x00000000000000000000000000000000000000d4";
const GOVERNOR = "0x00000000000000000000000000000000000000e5";
const simulate = vi.fn();
const write = vi.fn();
const registry = { admins: {} as Record<string, boolean> };
const net = { wallet: [true, 0] as [boolean, number], timelock: [false, 0] as [boolean, number], governor: false };
const client = {
  simulateContract: simulate,
  waitForTransactionReceipt: vi.fn(),
  readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
    if (functionName === "canCall") return args[0] === ME ? net.wallet : net.timelock;
    if (functionName === "communityAdmins") return registry.admins[String(args[1])] ?? false;
    if (functionName === "getTargetFunctionRole") return 0n;
    throw new Error("unexpected");
  },
};

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "connected", address: ME }),
  usePublicClient: () => client,
  useWriteContract: () => ({ writeContractAsync: write }),
}));

vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({
    isLoading: false,
    modules: net.governor ? { accessManager: AM, governor: GOVERNOR, timelock: TIMELOCK } : { accessManager: AM },
  }),
}));

import { moduleCallDraftKey, parseCallDraft } from "../../../lib/admin/module-call";
import { COMMUNITY_ROLE_HASHES } from "../../../lib/roles/roles";
import { RoleChangeForm } from "../../../components/roles/role-change-form";

const AM = "0x3333333333333333333333333333333333333333";

describe("RoleChangeForm", () => {
  beforeEach(() => {
    simulate.mockReset();
    write.mockReset();
    net.wallet = [true, 0];
    net.timelock = [false, 0];
    net.governor = false;
    registry.admins = {};
    window.sessionStorage.clear();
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
    const button = screen.getByRole("button", { name: /Otorgar|Grant/ });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(write).toHaveBeenCalledWith({ functionName: "grantRole", chainId: 84532 }));
    expect(simulate.mock.calls[0][0]).toMatchObject({ functionName: "grantRole", args: [16n, OTHER, 0] });
    expect(simulate.mock.calls[0][0]).not.toHaveProperty("gas");
  });

  it("shows a distinct 'waiting for your signature' state while the wallet prompt is open, not 'Simulating'", async () => {
    simulate.mockResolvedValue({ request: { functionName: "grantRole" } });
    let sign: (hash: string) => void = () => {};
    write.mockImplementation(() => new Promise<string>((resolve) => (sign = resolve)));
    render(
      <RoleChangeForm communityId={1} source="access" action="grant" accessManager={AM} context={{ adminHolders: [ME, OTHER], protectedAccounts: [] }} initial={{ roleKey: "16", account: OTHER }} />
    );
    const button = screen.getByRole("button", { name: /Otorgar|Grant/ });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(screen.getByRole("status").textContent).toMatch(/Waiting for your signature|Esperando tu firma/);
    expect(screen.queryByText(/Simulating|Simulando/)).toBeNull();
    sign("0xhash");
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Transaction sent|Transacción enviada/));
  });

  it("shows the simulation revert reason and never writes", async () => {
    simulate.mockRejectedValue(Object.assign(new Error("long"), { shortMessage: "AccessManagerUnauthorizedAccount" }));
    render(
      <RoleChangeForm communityId={1} source="access" action="grant" accessManager={AM} context={{ adminHolders: [ME, OTHER], protectedAccounts: [] }} initial={{ roleKey: "16", account: OTHER }} />
    );
    const button = screen.getByRole("button", { name: /Otorgar|Grant/ });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/AccessManagerUnauthorizedAccount/));
    expect(write).not.toHaveBeenCalled();
  });

  it("a rejected signature shows a neutral message, not 'simulation failed'", async () => {
    simulate.mockResolvedValue({ request: { functionName: "grantRole" } });
    write.mockRejectedValue(Object.assign(new Error("x"), { name: "UserRejectedRequestError", shortMessage: "User rejected the request." }));
    render(
      <RoleChangeForm communityId={1} source="access" action="grant" accessManager={AM} context={{ adminHolders: [ME, OTHER], protectedAccounts: [] }} initial={{ roleKey: "16", account: OTHER }} />
    );
    const button = screen.getByRole("button", { name: /Otorgar|Grant/ });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Rechazaste la firma|You rejected the signature/));
    expect(screen.getByRole("alert").textContent).not.toMatch(/simulación|simulation/i);
  });

  it("F-02: Governance-managed stores an accessManager proposal draft instead of sending", async () => {
    net.wallet = [false, 0];
    net.timelock = [true, 0];
    net.governor = true;
    render(
      <RoleChangeForm communityId={1} source="access" action="grant" accessManager={AM} context={{ adminHolders: [ME, OTHER], protectedAccounts: [] }} initial={{ roleKey: "16", account: OTHER }} />
    );
    const button = screen.getByRole("button", { name: /Otorgar|Grant/ });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByTestId("governance-fallback")).toBeInTheDocument());
    expect(parseCallDraft(window.sessionStorage.getItem(moduleCallDraftKey(1)))).toMatchObject({ targetId: "accessManager", functionName: "grantRole" });
    expect(simulate).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("F-02: Admin-managed wallet without the role is disabled with the role named", async () => {
    net.wallet = [false, 0];
    render(
      <RoleChangeForm communityId={1} source="access" action="grant" accessManager={AM} context={{ adminHolders: [ME, OTHER], protectedAccounts: [] }} initial={{ roleKey: "16", account: OTHER }} />
    );
    await waitFor(() => expect(screen.getByTestId("role-write-surface").textContent).toMatch(/needs role Admin|requiere el rol Admin/));
    expect(screen.getByRole("button", { name: /Otorgar|Grant/ })).toBeDisabled();
  });

  it("requires explicit confirmation to remove ADMIN from a protected account", async () => {
    render(
      <RoleChangeForm communityId={1} source="access" action="revoke" accessManager={AM} context={{ adminHolders: [ME, OTHER], protectedAccounts: [OTHER] }} initial={{ roleKey: "0", account: OTHER }} />
    );
    const button = screen.getByRole("button", { name: /Revocar|Revoke/ });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(simulate).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("community source authorizes through CommunityRegistry.communityAdmins, not AccessManager canCall", async () => {
    net.wallet = [false, 0];
    registry.admins = { [ME]: true };
    render(
      <RoleChangeForm communityId={1} source="community" action="grant" context={{ adminHolders: [ME], protectedAccounts: [] }} initial={{ roleKey: COMMUNITY_ROLE_HASHES.moderator, account: OTHER }} />
    );
    const button = screen.getByRole("button", { name: /Otorgar|Grant/ });
    await waitFor(() => expect(screen.getByTestId("role-write-surface").textContent).not.toMatch(/needs role|requiere el rol/));
    expect(simulate).not.toHaveBeenCalled();
    await waitFor(() => expect(button).toBeEnabled());
  });

  it("community source is disabled for a wallet that is AccessManager-authorized but not a registry admin", async () => {
    net.wallet = [true, 0];
    registry.admins = {};
    render(
      <RoleChangeForm communityId={1} source="community" action="revoke" context={{ adminHolders: [ME], protectedAccounts: [] }} initial={{ roleKey: COMMUNITY_ROLE_HASHES.moderator, account: OTHER }} />
    );
    await waitFor(() => expect(screen.getByRole("button", { name: /Revocar|Revoke/ })).toBeDisabled());
  });
});
