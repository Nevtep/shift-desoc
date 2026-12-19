import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("wagmi", () => ({ useChainId: () => 84532 }));
vi.mock("../../../components/settings/sbt-add-ons-panel", () => ({ SbtAddOnsPanel: () => <div data-testid="sbt-add-ons-stub" /> }));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ isLoading: false, modules: { accessManager: "0x00000000000000000000000000000000000000a2" } }),
}));
vi.mock("../../../hooks/useCommunityRegistryRecord", () => ({
  useCommunityRegistryRecord: () => ({
    registry: { address: "0x0000000000000000000000000000000000000101", abi: [] },
    record: null,
    isLoading: false,
    isError: false,
  }),
}));
vi.mock("../../../components/admin/module-call-form", () => ({
  ModuleCallForm: (props: { functionName: string; timelockGated?: boolean }) => (
    <div data-testid={`form-${props.functionName}`} data-gated={String(Boolean(props.timelockGated))} />
  ),
}));

import { SettingsPanel } from "../../../components/settings/settings-panel";

describe("SettingsPanel registry timelock gate (R-02)", () => {
  it("gates the metadata and parent writers, which CommunityRegistry restricts to the timelock", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ cid: "bafy123" }) })));
    render(<SettingsPanel communityId={1} />);
    fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "Shift" } });
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(screen.getByTestId("form-updateCommunityMetadataURI")).toBeInTheDocument());
    expect(screen.getByTestId("form-updateCommunityMetadataURI").dataset.gated).toBe("true");
    expect(screen.getByTestId("form-updateParentCommunity").dataset.gated).toBe("true");
    // setCommunityStatus is community-admin gated, not timelock gated.
    expect(screen.getByTestId("form-setCommunityStatus").dataset.gated).toBe("false");
    vi.unstubAllGlobals();
  });
});
