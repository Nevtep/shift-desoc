import { StrictMode, createElement, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ZERO = "0x0000000000000000000000000000000000000000";
const A1 = "0x00000000000000000000000000000000000000a1";
const B1 = "0x00000000000000000000000000000000000000b1";

const client = vi.hoisted(() => ({ raw: {}, readContract: vi.fn() }));
vi.mock("../../../hooks/useCachedPublicClient", () => ({ useCachedPublicClient: () => client }));

import { useCommunityModules } from "../../../hooks/useCommunityModules";

const tuple = (access: string) => Array.from({ length: 28 }, (_, i) => (i === 0 ? access : ZERO));
const flush = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const idOf = (call: unknown[]) => Number((call[0] as { args: [bigint] }).args[0]);

beforeEach(() => {
  vi.useFakeTimers();
  client.readContract.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("useCommunityModules shared store (SHI-358)", () => {
  it("two communities never share data", async () => {
    client.readContract.mockImplementation(async (req: { args: [bigint] }) => tuple(req.args[0] === 101n ? A1 : B1));
    const a = renderHook(() => useCommunityModules({ communityId: 101, chainId: 84532 }));
    const b = renderHook(() => useCommunityModules({ communityId: 102, chainId: 84532 }));
    await flush();
    expect(a.result.current.modules?.accessManager).toBe(A1);
    expect(b.result.current.modules?.accessManager).toBe(B1);
    a.unmount();
    b.unmount();
  });

  it("switching community never exposes the previous community's modules and leaves no timer behind", async () => {
    client.readContract.mockImplementation(async (req: { args: [bigint] }) => {
      if (req.args[0] === 201n) return tuple(A1);
      throw new Error("down");
    });
    const h = renderHook(({ id }) => useCommunityModules({ communityId: id, chainId: 84532 }), { initialProps: { id: 201 } });
    await flush();
    expect(h.result.current.modules?.accessManager).toBe(A1);
    h.rerender({ id: 202 });
    expect(h.result.current.modules).toBeNull();
    await flush();
    expect(h.result.current.isError).toBe(true);
    expect(h.result.current.modules).toBeNull();
    h.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("switching chain uses a different entry", async () => {
    client.readContract.mockResolvedValue(tuple(A1));
    const h = renderHook(({ chainId }) => useCommunityModules({ communityId: 301, chainId }), { initialProps: { chainId: 84532 } });
    await flush();
    expect(h.result.current.modules?.accessManager).toBe(A1);
    const calls = client.readContract.mock.calls.length;
    h.rerender({ chainId: 999_999 });
    // unsupported chain: no registry, no read, no stale modules, and a reason instead of loading
    expect(h.result.current.modules).toBeNull();
    expect(h.result.current.isUnavailable).toBe(true);
    expect(h.result.current.isLoading).toBe(false);
    await flush();
    expect(client.readContract.mock.calls.length).toBe(calls);
    h.unmount();
  });

  it("a Retry during a pending backoff does not schedule twice", async () => {
    client.readContract.mockRejectedValue(new Error("down"));
    const h = renderHook(() => useCommunityModules({ communityId: 401, chainId: 84532 }));
    await flush();
    expect(client.readContract).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => h.result.current.refetch());
    await flush();
    expect(client.readContract).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
    await flush(2_000);
    expect(client.readContract).toHaveBeenCalledTimes(3);
    h.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a Retry while a read is running does not start a second read", async () => {
    let reject!: (e: Error) => void;
    client.readContract.mockImplementationOnce(() => new Promise((_, r) => (reject = r)));
    const h = renderHook(() => useCommunityModules({ communityId: 501, chainId: 84532 }));
    await act(async () => h.result.current.refetch());
    expect(client.readContract).toHaveBeenCalledTimes(1);
    client.readContract.mockResolvedValue(tuple(A1));
    await act(async () => reject(new Error("down")));
    expect(h.result.current.isError).toBe(true);
    await flush(2_000);
    expect(h.result.current.modules?.accessManager).toBe(A1);
    h.unmount();
  });

  it("unmounting the last user during a failing read leaves no timer and a remount reads afresh", async () => {
    let reject!: (e: Error) => void;
    client.readContract.mockImplementationOnce(() => new Promise((_, r) => (reject = r)));
    const first = renderHook(() => useCommunityModules({ communityId: 601, chainId: 84532 }));
    first.unmount();
    await act(async () => reject(new Error("down")));
    expect(vi.getTimerCount()).toBe(0);
    client.readContract.mockResolvedValue(tuple(A1));
    const second = renderHook(() => useCommunityModules({ communityId: 601, chainId: 84532 }));
    await flush();
    expect(second.result.current.modules?.accessManager).toBe(A1);
    expect(second.result.current.isError).toBe(false);
    second.unmount();
  });

  it("the entry survives while one user stays, and is dropped with the last one", async () => {
    client.readContract.mockRejectedValue(new Error("down"));
    const a = renderHook(() => useCommunityModules({ communityId: 701, chainId: 84532 }));
    const b = renderHook(() => useCommunityModules({ communityId: 701, chainId: 84532 }));
    await flush();
    a.unmount();
    expect(vi.getTimerCount()).toBe(1);
    b.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("StrictMode reads the node at most twice on mount", async () => {
    client.readContract.mockResolvedValue(tuple(A1));
    const wrapper = ({ children }: { children: ReactNode }) => createElement(StrictMode, null, children);
    const h = renderHook(() => useCommunityModules({ communityId: 801, chainId: 84532 }), { wrapper });
    await flush();
    expect(h.result.current.modules?.accessManager).toBe(A1);
    expect(client.readContract.mock.calls.filter((c) => idOf(c) === 801).length).toBeLessThanOrEqual(2);
    h.unmount();
  });

  it("a disabled hook is idle, not loading", () => {
    const h = renderHook(() => useCommunityModules({ communityId: 901, chainId: 84532, enabled: false }));
    expect(h.result.current).toMatchObject({ modules: null, isLoading: false, isError: false, isUnavailable: true });
    expect(client.readContract).not.toHaveBeenCalled();
    h.unmount();
  });
});

describe("useCommunityModules shared entry stays bound to its community (SHI-358 review)", () => {
  it("a subscriber that moves to another community never makes the first entry read that community", async () => {
    client.readContract.mockRejectedValue(new Error("down"));
    const a = renderHook(() => useCommunityModules({ communityId: 1001, chainId: 84532 }));
    const b = renderHook(({ id }) => useCommunityModules({ communityId: id, chainId: 84532 }), { initialProps: { id: 1001 } });
    await flush();
    expect(a.result.current.isError).toBe(true);
    client.readContract.mockImplementation(async (req: { args: [bigint] }) => tuple(req.args[0] === 1001n ? A1 : B1));
    b.rerender({ id: 1002 });
    await flush();
    // the pending new attempt of community 1001 fires, and A presses Retry too
    await flush(2_000);
    await act(async () => a.result.current.refetch());
    await flush();
    expect(client.readContract.mock.calls.filter((c) => idOf(c) === 1002).length).toBeGreaterThan(0);
    expect(a.result.current.modules?.accessManager).toBe(A1);
    expect(b.result.current.modules?.accessManager).toBe(B1);
    for (const call of client.readContract.mock.calls.slice(1)) {
      // every read published under 1001 asked for 1001: A never shows 1002's modules
      if (idOf(call) !== 1002) expect(idOf(call)).toBe(1001);
    }
    a.unmount();
    b.unmount();
  });
});

describe("useCommunityModules re-reads a cached entry when a page mounts (SHI-358 review)", () => {
  it("a module changed on-chain shows on the next page mount without a reload, keeping the old data meanwhile", async () => {
    client.readContract.mockResolvedValue(tuple(A1));
    const layout = renderHook(() => useCommunityModules({ communityId: 1101, chainId: 84532 }));
    await flush();
    expect(layout.result.current.modules?.accessManager).toBe(A1);

    await flush(60_000);
    let resolve!: (v: unknown) => void;
    client.readContract.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const page = renderHook(() => useCommunityModules({ communityId: 1101, chainId: 84532 }));
    await flush();
    // while the new read runs, the current modules stay visible and nothing is "loading"
    expect(page.result.current.modules?.accessManager).toBe(A1);
    expect(page.result.current.isLoading).toBe(false);
    await act(async () => resolve(tuple(B1)));
    expect(layout.result.current.modules?.accessManager).toBe(B1);
    expect(page.result.current.modules?.accessManager).toBe(B1);
    layout.unmount();
    page.unmount();
  });

  it("a failed background read keeps the modules it had", async () => {
    client.readContract.mockResolvedValue(tuple(A1));
    const layout = renderHook(() => useCommunityModules({ communityId: 1201, chainId: 84532 }));
    await flush(60_000);
    client.readContract.mockRejectedValueOnce(new Error("down"));
    const page = renderHook(() => useCommunityModules({ communityId: 1201, chainId: 84532 }));
    await flush();
    expect(page.result.current.modules?.accessManager).toBe(A1);
    expect(page.result.current.isError).toBe(false);
    layout.unmount();
    page.unmount();
  });
});
