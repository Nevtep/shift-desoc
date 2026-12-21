import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const refetch = vi.hoisted(() => vi.fn());
vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useReadContract: () => ({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("../../../hooks/useCommunityModules", async (original) => ({
  ...(await original<object>()),
  useCommunityModules: () => ({ modules: null, isLoading: false, isError: true, refetch }),
}));

import { useAppealChainState, useEngagementChainState } from "../../../hooks/useEngagementChainState";

describe("engagement and appeal chain state after a failed read of the modules (SHI-358)", () => {
  it("the appeal panel stops loading: the read is an error and its Retry reads the modules again", () => {
    const { result } = renderHook(() => useAppealChainState({ communityId: 1, appealId: 2, enabled: true }));
    expect(result.current.isError).toBe(true);
    void result.current.refetch();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("an engagement read reports the error too", () => {
    const { result } = renderHook(() => useEngagementChainState({ communityId: 1, engagementId: 2, enabled: true }));
    expect(result.current.isError).toBe(true);
  });
});
