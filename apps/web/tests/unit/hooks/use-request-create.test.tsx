import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const HUB = "0x00000000000000000000000000000000000000b1";
const REGISTRY = "0x00000000000000000000000000000000000000b2";

const w = vi.hoisted(() => ({
  write: vi.fn(),
  waitReceipt: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: w.push, refresh: w.refresh }) }));
vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ address: "0x00000000000000000000000000000000000000a1", status: "connected" }),
  usePublicClient: () => ({
    readContract: vi.fn().mockResolvedValue(7n),
    waitForTransactionReceipt: w.waitReceipt,
  }),
  useWriteContract: () => ({ writeContractAsync: w.write, isPending: false, error: null }),
  useReadContract: () => ({ data: undefined, isFetching: false }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({
  COMMUNITY_MODULE_ABIS: { requestHub: [], valuableActionRegistry: [] },
  useCommunityModules: () => ({ modules: { requestHub: HUB, valuableActionRegistry: REGISTRY }, isFetching: false }),
}));

import { useRequestCreate } from "../../../hooks/useRequestCreate";

async function fill(result: { current: ReturnType<typeof useRequestCreate> }) {
  await act(async () => {
    result.current.setTitle("T");
    result.current.setBody("B");
  });
}

describe("useRequestCreate receipts", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    w.write.mockReset().mockResolvedValue("0xaaa");
    w.waitReceipt.mockReset();
    w.push.mockReset();
    w.refresh.mockReset();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ cid: "bafy" }) }));
    vi.spyOn(window, "alert").mockImplementation(() => {});
  });

  it("does not report success when the create transaction reverted", async () => {
    w.waitReceipt.mockResolvedValue({ status: "reverted", logs: [] });
    const onSuccess = vi.fn();
    const { result } = renderHook(() => useRequestCreate({ toastPush: vi.fn(), successRedirectHref: "/x" }));
    await fill(result);
    await act(async () => {
      await result.current.handleSubmit(onSuccess);
    });
    expect(window.alert).toHaveBeenCalledWith(expect.stringMatching(/reverted/i));
    expect(result.current.successMessage).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(w.push).not.toHaveBeenCalled();
    expect(w.write).toHaveBeenCalledTimes(1);
  });

  it("does not say the Valuable Action was linked when the link transaction reverted", async () => {
    w.waitReceipt.mockResolvedValueOnce({ status: "success", logs: [] }).mockResolvedValueOnce({ status: "reverted", logs: [] });
    const { result } = renderHook(() => useRequestCreate({ toastPush: vi.fn() }));
    await fill(result);
    await act(async () => {
      result.current.setRequestType("execution");
      result.current.setSelectedValuableActionId("3");
    });
    await act(async () => {
      await result.current.handleSubmit();
    });
    expect(window.alert).toHaveBeenCalledWith(expect.stringMatching(/reverted/i));
    expect(result.current.successMessage ?? "").not.toMatch(/linked/i);
  });
});
