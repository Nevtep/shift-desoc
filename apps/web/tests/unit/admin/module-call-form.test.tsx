import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import tokenArtifact from "../../../abis/StoreCatalog.json" assert { type: "json" };
import { moduleCallDraftKey, parseCallDraft } from "../../../lib/admin/module-call";

const ME = "0x00000000000000000000000000000000000000a1";
const TOKEN = "0x00000000000000000000000000000000000000c1";
const AM = "0x00000000000000000000000000000000000000a2";
const TIMELOCK = "0x00000000000000000000000000000000000000d4";
const GOVERNOR = "0x00000000000000000000000000000000000000e5";

const net = { wallet: [false, 0] as [boolean, number], timelock: [false, 0] as [boolean, number], governor: false, modulesError: false };
const modulesRefetch = vi.fn();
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
  useCommunityModules: () =>
    net.modulesError
      ? { isLoading: false, isError: true, modules: null, refetch: modulesRefetch }
      : {
          isLoading: false,
          modules: net.governor ? { accessManager: AM, governor: GOVERNOR, timelock: TIMELOCK } : { accessManager: AM },
          refetch: modulesRefetch,
        },
}));

import { ModuleCallForm, type ModuleCallFormLabels } from "../../../components/admin/module-call-form";
import { describeWriteSurfaceReason, getWriteSurfaceI18n } from "../../../lib/i18n-write-surface";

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

const renderForm = (props: { mapError?: (error: unknown) => string } = {}) =>
  render(
    <ModuleCallForm
      communityId={1}
      targetId="storeCatalog"
      target={TOKEN}
      accessManager={AM}
      abi={tokenArtifact.abi as never}
      functionName="pause"
      fields={[]}
      buildArgs={() => []}
      summary={() => "Pause token"}
      labels={labels}
      {...props}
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

  it("shows the text the caller gives for a failed call, with the original error at hand", async () => {
    net.wallet = [true, 0];
    const cause = new Error("raw");
    simulate.mockRejectedValue(cause);
    const mapError = vi.fn(() => "readable");
    renderForm({ mapError });
    const button = screen.getByRole("button", { name: "Go" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("readable"));
    expect(mapError).toHaveBeenCalledWith(expect.objectContaining({ cause }));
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
      targetId: "storeCatalog",
      functionName: "pause",
    });
    expect(write).not.toHaveBeenCalled();
  });
});

describe("ModuleCallForm select fields (SHI-331)", () => {
  it("renders a field with options as a select and parses the chosen value with the field kind", async () => {
    net.wallet = [true, 0];
    simulate.mockResolvedValue({ request: {} });
    write.mockResolvedValue("0xabc");
    const buildArgs = vi.fn((v: Record<string, unknown>) => [v.projectId]);
    render(
      <ModuleCallForm
        communityId={1}
        targetId="storeCatalog"
        target={TOKEN}
        accessManager={AM}
        abi={tokenArtifact.abi as never}
        functionName="pause"
        fields={[{ name: "projectId", label: "Project", kind: "uint", defaultValue: "0", options: [{ value: "0", label: "Whole community" }, { value: "4", label: "#4 Hens" }] }]}
        buildArgs={buildArgs}
        summary={() => "x"}
        labels={labels}
      />
    );
    const select = screen.getByLabelText("Project") as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    expect([...select.options].map((o) => o.textContent)).toEqual(["Whole community", "#4 Hens"]);
    fireEvent.change(select, { target: { value: "4" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Go" })).not.toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() => expect(buildArgs).toHaveBeenCalledWith({ projectId: 4n }));
  });
});

describe("ModuleCallForm when the community modules cannot be read (SHI-358)", () => {
  it("keeps the submit disabled, says the read failed (not that the module is missing) and its Retry reads again", async () => {
    net.modulesError = true;
    net.wallet = [true, 0];
    modulesRefetch.mockReset();
    renderForm();
    const ws = getWriteSurfaceI18n();
    await waitFor(() => expect(screen.getByTestId("authority-pause").textContent).toBe(describeWriteSurfaceReason("modules_unreadable")));
    expect(screen.getByTestId("authority-pause").textContent).not.toBe("mm");
    expect(screen.getByRole("button", { name: "Go" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: ws.retryModules }));
    expect(modulesRefetch).toHaveBeenCalledTimes(1);
    net.modulesError = false;
    net.wallet = [false, 0];
  });
});
