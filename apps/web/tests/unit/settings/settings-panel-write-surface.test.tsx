import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { REGISTRY, AM, ME, TIMELOCK, GOVERNOR } = vi.hoisted(() => ({
  REGISTRY: "0x0000000000000000000000000000000000000101",
  AM: "0x00000000000000000000000000000000000000a2",
  ME: "0x00000000000000000000000000000000000000a1",
  TIMELOCK: "0x00000000000000000000000000000000000000d4",
  GOVERNOR: "0x00000000000000000000000000000000000000e5",
}));

const state = vi.hoisted(() => ({ admin: "" }));
const send = vi.hoisted(() => vi.fn());
const client = vi.hoisted(() => ({
  simulateContract: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  readContract: vi.fn(),
}));

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "connected", address: ME }),
  usePublicClient: () => client,
  useWriteContract: () => ({ writeContractAsync: send }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({
    isLoading: false,
    modules: { accessManager: AM, timelock: TIMELOCK, governor: GOVERNOR },
  }),
}));
vi.mock("../../../hooks/useCommunityRegistryRecord", async () => {
  const { getTargetAbi } = await import("../../../lib/actions/registry");
  const registry = { address: REGISTRY, abi: getTargetAbi("communityRegistry") };
  return {
    useCommunityRegistryRecord: () => ({ registry, record: null, isLoading: false, isError: false }),
  };
});

import { SettingsPanel } from "../../../components/settings/settings-panel";
import { getSettingsI18n } from "../../../lib/i18n-settings";

const t = getSettingsI18n();
const statusForm = () => within(screen.getByRole("form", { name: t.statusTitle }));

/** The writers of the community settings follow the ADMIN_ROLE of the community's AccessManager (SHI-441). */
describe("SettingsPanel write surface", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.simulateContract.mockResolvedValue({});
    send.mockResolvedValue("0xhash");
    client.readContract.mockImplementation(async (call: { address: string; functionName: string; args: string[] }) => {
      if (call.address !== AM) throw new Error(`authority read from ${call.address}`);
      if (call.functionName === "getTargetFunctionRole") return 0n;
      return [call.args[0] === state.admin, 0];
    });
  });

  it("lets a wallet that is admin write directly", async () => {
    state.admin = ME;
    render(<SettingsPanel communityId={7} />);
    const button = await waitFor(() => statusForm().getByRole("button", { name: t.submitDirect }));
    fireEvent.click(button);

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][0]).toMatchObject({
      address: REGISTRY,
      functionName: "setCommunityStatus",
      args: [7n, true],
    });
  });

  it("offers a proposal when the timelock is the admin", async () => {
    state.admin = TIMELOCK;
    render(<SettingsPanel communityId={7} />);
    await waitFor(() => statusForm().getByRole("button", { name: t.submitGovernance }));
    expect(statusForm().queryByRole("button", { name: t.submitDirect })).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});
