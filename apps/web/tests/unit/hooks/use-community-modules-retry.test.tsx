import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ZERO = "0x0000000000000000000000000000000000000000";
const ACCESS = "0x00000000000000000000000000000000000000a1";

const client = vi.hoisted(() => ({ raw: {}, readContract: vi.fn() }));
vi.mock("../../../hooks/useCachedPublicClient", () => ({ useCachedPublicClient: () => client }));

import { useCommunityModules } from "../../../hooks/useCommunityModules";

const tuple = () => Array.from({ length: 28 }, (_, i) => (i === 0 ? ACCESS : ZERO));
const flush = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  client.readContract.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("useCommunityModules after a failed read", () => {
  it("shows the failure, then recovers on its own when the node works again", async () => {
    client.readContract.mockRejectedValueOnce(new Error("429 Too Many Requests")).mockResolvedValue(tuple());
    const { result } = renderHook(() => useCommunityModules({ communityId: 1, chainId: 84532 }));

    await flush();
    expect(result.current.isError).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.modules).toBeNull();

    await flush(60_000);
    expect(result.current.isError).toBe(false);
    expect(result.current.modules?.accessManager).toBe(ACCESS);
  });

  it("waits longer between each attempt and stops after a limit", async () => {
    client.readContract.mockRejectedValue(new Error("down"));
    renderHook(() => useCommunityModules({ communityId: 1, chainId: 84532 }));

    await flush();
    expect(client.readContract).toHaveBeenCalledTimes(1);
    await flush(1_999);
    expect(client.readContract).toHaveBeenCalledTimes(1);
    await flush(1);
    expect(client.readContract).toHaveBeenCalledTimes(2);
    await flush(3_999);
    expect(client.readContract).toHaveBeenCalledTimes(2);
    await flush(1);
    expect(client.readContract).toHaveBeenCalledTimes(3);

    await flush(10 * 60_000);
    const total = client.readContract.mock.calls.length;
    expect(total).toBeLessThanOrEqual(7);
    await flush(10 * 60_000);
    expect(client.readContract).toHaveBeenCalledTimes(total);
  });

  it("Retry after the limit reads again, and every page using the hook gets the result", async () => {
    client.readContract.mockRejectedValue(new Error("down"));
    const a = renderHook(() => useCommunityModules({ communityId: 1, chainId: 84532 }));
    const b = renderHook(() => useCommunityModules({ communityId: 1, chainId: 84532 }));
    await flush(10 * 60_000);
    expect(a.result.current.isError).toBe(true);
    expect(b.result.current.isError).toBe(true);

    client.readContract.mockResolvedValue(tuple());
    await act(async () => a.result.current.refetch());
    await flush();
    expect(a.result.current.modules?.accessManager).toBe(ACCESS);
    expect(b.result.current.modules?.accessManager).toBe(ACCESS);
    expect(b.result.current.isError).toBe(false);
  });

  it("asks the node once for every user of the same community", async () => {
    client.readContract.mockResolvedValue(tuple());
    renderHook(() => useCommunityModules({ communityId: 1, chainId: 84532 }));
    renderHook(() => useCommunityModules({ communityId: 1, chainId: 84532 }));
    renderHook(() => useCommunityModules({ communityId: 1, chainId: 84532 }));
    await flush();
    expect(client.readContract).toHaveBeenCalledTimes(1);
  });
});
