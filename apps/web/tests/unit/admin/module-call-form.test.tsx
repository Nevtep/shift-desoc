import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import tokenArtifact from "../../../abis/CommunityToken.json" assert { type: "json" };
import { moduleCallDraftKey, parseCallDraft } from "../../../lib/admin/module-call";

const ME = "0x00000000000000000000000000000000000000a1";
const TOKEN = "0x00000000000000000000000000000000000000c1";
const AM = "0x00000000000000000000000000000000000000a2";
const TIMELOCK = "0x00000000000000000000000000000000000000d4";
const GOVERNOR = "0x00000000000000000000000000000000000000e5";

const net = { wallet: [false, 0] as [boolean, number], timelock: [false, 0] as [boolean, number], governor: false };
const simulate = vi.fn();
const write = vi.fn();
const client = {
  simulateContract: simulate,
  waitForTransactionReceipt: vi.fn(),
  readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
    if (functionName === "canCall") return args[0] === ME ? net.wallet : net.timelock;
    if (functionName === "getTargetFunctionRole") return 8n;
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

import { ModuleCallForm, type ModuleCallFormLabels } from "../../../components/admin/module-call-form";

const labels: ModuleCallFormLabels = {
  title: "Pause",
  submitDirect: "Go",
  submitGovernance: "Propose",
  authorityVerified: "verified",
  authorityGovernance: "governance",
  authorityChecking: "checking",
  walletDisconnected: "wd",
  moduleMissing: "mm",
  success: "sent",
  draftSaved: "draft saved",
  draftFailed: "df",
  governanceLink: "gl",
};

const renderForm = () =>
  render(
    <ModuleCallForm
      communityId={1}
      targetId="communityToken"
      target={TOKEN}
      accessManager={AM}
      abi={tokenArtifact.abi as never}
      functionName="pause"
      fields={[]}
      buildArgs={() => []}
      summary={() => "Pause token"}
      labels={labels}
    />
  );

beforeEach(() => {
  simulate.mockReset();
  write.mockReset();
  net.wallet = [false, 0];
  net.timelock = [false, 0];
  net.governor = false;
  window.sessionStorage.clear();
});

describe("ModuleCallForm on useWriteSurface", () => {
  it("F-08: the direct path simulates before it writes", async () => {
    net.wallet = [true, 0];
    simulate.mockResolvedValue({ request: { functionName: "pause" } });
    write.mockResolvedValue("0xabc");
    renderForm();
    const button = await screen.findByRole("button", { name: "Go" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/sent 0xabc/));
    expect(simulate.mock.invocationCallOrder[0]).toBeLessThan(write.mock.invocationCallOrder[0]);
  });

  it("F-08: a reverting simulation shows its reason and never sends", async () => {
    net.wallet = [true, 0];
    simulate.mockRejectedValue(Object.assign(new Error("long"), { shortMessage: "Token is paused" }));
    renderForm();
    const button = await screen.findByRole("button", { name: "Go" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Token is paused"));
    expect(write).not.toHaveBeenCalled();
  });

  it("F-01: Admin-managed wallet without the role sees a disabled button with the role, not a proposal", async () => {
    renderForm();
    await waitFor(() => expect(screen.getByTestId("authority-pause").textContent).toMatch(/needs role Token: minter/));
    const button = screen.getByRole("button", { name: "Go" });
    expect(button).toBeDisabled();
    expect(button.getAttribute("aria-describedby")).toBe(screen.getByTestId("authority-pause").id);
    expect(screen.queryByRole("button", { name: "Propose" })).toBeNull();
  });

  it("Governance-managed: the same form stores a proposal draft", async () => {
    net.governor = true;
    net.timelock = [true, 0];
    renderForm();
    const button = await screen.findByRole("button", { name: "Propose" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("draft saved"));
    expect(parseCallDraft(window.sessionStorage.getItem(moduleCallDraftKey(1)))).toMatchObject({
      targetId: "communityToken",
      functionName: "pause",
    });
    expect(write).not.toHaveBeenCalled();
  });
});
