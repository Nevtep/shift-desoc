import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import catalogArtifact from "../../../abis/StoreCatalog.json" assert { type: "json" };
import disputesArtifact from "../../../abis/CommerceDisputes.json" assert { type: "json" };

const ME = "0x00000000000000000000000000000000000000a1";
const TARGET = "0x00000000000000000000000000000000000000c1";
const AM = "0x00000000000000000000000000000000000000a2";

const simulate = vi.fn();
const write = vi.fn();
const client = {
  simulateContract: simulate,
  waitForTransactionReceipt: vi.fn(),
  readContract: async ({ functionName }: { functionName: string }) => {
    if (functionName === "canCall") return [false, 0];
    if (functionName === "getTargetFunctionRole") return 0n;
    if (functionName === "arbitrationCost") return 123n;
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
  useCommunityModules: () => ({ isLoading: false, modules: { accessManager: AM } }),
}));

import { ModuleCallForm } from "../../../components/admin/module-call-form";
import { storeFormLabels } from "../../../components/commerce/store-form-labels";

const labels = storeFormLabels("Stock");

beforeEach(() => {
  simulate.mockReset().mockImplementation(async (request) => ({ request }));
  write.mockReset().mockResolvedValue("0xabc");
});

describe("a position holder without an AccessManager role", () => {
  const renderForm = () =>
    render(
      <ModuleCallForm
        communityId={1}
        target={TARGET}
        accessManager={AM}
        abi={catalogArtifact.abi as never}
        functionName="addStock"
        callerTokenField="positionTokenId"
        fields={[{ name: "positionTokenId", label: "Position", kind: "uint" }]}
        buildArgs={(v) => [1n, 2n, v.positionTokenId]}
        summary={() => "stock"}
        labels={labels}
      />
    );

  it("can send once they name their position, and the call is still simulated first", async () => {
    renderForm();
    const button = screen.getByRole("button", { name: labels.submitDirect });
    await waitFor(() => expect(screen.getByTestId("authority-addStock").textContent).not.toBe(labels.authorityChecking));
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Position"), { target: { value: "5" } });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(simulate).toHaveBeenCalledWith(expect.objectContaining({ args: [1n, 2n, 5n], account: ME }));
  });

  it("stays disabled with position 0", async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText("Position"), { target: { value: "0" } });
    await waitFor(() => expect(screen.getByTestId("authority-addStock").textContent).not.toBe(labels.authorityChecking));
    expect(screen.getByRole("button", { name: labels.submitDirect })).toBeDisabled();
  });
});

describe("a payable call", () => {
  it("sends the value read from the contract (rejectClaimOffer pays the arbitration)", async () => {
    render(
      <ModuleCallForm
        communityId={1}
        target={TARGET}
        abi={disputesArtifact.abi as never}
        functionName="rejectClaimOffer"
        unrestricted
        valueFrom="arbitrationCost"
        fields={[]}
        buildArgs={() => [7n, ""]}
        summary={() => "reject"}
        labels={labels}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: labels.submitDirect }));
    await waitFor(() => expect(write).toHaveBeenCalledWith(expect.objectContaining({ value: 123n })));
    expect(simulate).toHaveBeenCalledWith(expect.objectContaining({ value: 123n }));
  });
});
