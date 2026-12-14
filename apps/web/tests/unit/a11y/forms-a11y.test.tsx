import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "0x00000000000000000000000000000000000000a1";
const write = vi.fn();

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "connected", address: ME }),
  usePublicClient: () => ({ simulateContract: vi.fn() }),
  useWriteContract: () => ({ writeContractAsync: write }),
}));
vi.mock("../../../hooks/useModuleCallAuthority", () => ({
  useModuleCallAuthority: () => ({ isChecking: false, status: "verified", hasDirectWrite: true }),
  useCommunityAdminAuthority: () => ({ isChecking: false, status: "verified", hasDirectWrite: true }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ isLoading: false, modules: {} }),
}));

import tokenArtifact from "../../../abis/CommunityToken.json" assert { type: "json" };
import { ModuleCallForm, type ModuleCallFormLabels } from "../../../components/admin/module-call-form";
import { RoleChangeForm } from "../../../components/roles/role-change-form";
import { TxButton } from "../../../components/members/tx-button";

const labels: ModuleCallFormLabels = {
  title: "T", submitDirect: "Go", submitGovernance: "Draft", authorityVerified: "ok", authorityGovernance: "gov",
  authorityChecking: "chk", walletDisconnected: "wd", moduleMissing: "mm", success: "s", draftSaved: "ds", draftFailed: "df", governanceLink: "gl",
};

describe("form accessibility", () => {
  beforeEach(() => write.mockReset());

  it("TxButton announces failures with role=alert", async () => {
    write.mockRejectedValue(new Error("boom"));
    render(<TxButton address={ME} abi={[]} functionName="f" args={[]} label="Send" successLabel="ok" failedLabel="failed" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/failed/));
  });

  it("ModuleCallForm links help text to its input via aria-describedby", () => {
    render(
      <ModuleCallForm
        communityId={1}
        targetId="communityRegistry"
        target={ME}
        abi={[]}
        functionName="f"
        fields={[{ name: "x", label: "X field", kind: "text", help: "Helpful hint" }]}
        buildArgs={() => []}
        summary={() => "s"}
        labels={labels}
      />
    );
    const input = screen.getByLabelText(/X field/);
    const id = input.getAttribute("aria-describedby");
    expect(id).toBeTruthy();
    expect(document.getElementById(id!)?.textContent).toBe("Helpful hint");
  });

  it("ModuleCallForm reports submit errors with role=alert", async () => {
    render(
      <ModuleCallForm
        communityId={1}
        targetId="communityRegistry"
        target={ME}
        abi={tokenArtifact.abi as never}
        functionName="pause"
        fields={[{ name: "x", label: "X field", kind: "text" }]}
        buildArgs={() => {
          throw new Error("bad input");
        }}
        summary={() => "s"}
        labels={labels}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/bad input/));
  });

  it("RoleChangeForm marks the account input invalid and describes it with the reason", () => {
    render(
      <RoleChangeForm communityId={1} source="access" action="revoke" accessManager={ME} context={{ adminHolders: [ME], protectedAccounts: [ME] }} initial={{ roleKey: "0", account: ME }} />
    );
    const input = screen.getByPlaceholderText("0x…");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const alert = screen.getByRole("alert");
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
  });
});
