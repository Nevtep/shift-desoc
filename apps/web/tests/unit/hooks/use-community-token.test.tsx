import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SBT = "0x00000000000000000000000000000000000000b7";
const AM = "0x00000000000000000000000000000000000000a2";
const TOKEN = "0x00000000000000000000000000000000000000c1";
const chain = vi.hoisted(() => ({ down: false, code: "0x6000" as string | undefined, asked: [] as string[] }));
const addons = vi.hoisted(() => ({ value: {} as Record<string, unknown>, asked: [] as unknown[] }));
vi.mock("../../../hooks/useSbtAddons", () => ({ useSbtAddons: (sbt: unknown) => (addons.asked.push(sbt), { isError: false, refetch: vi.fn(), ...addons.value }) }));

vi.mock("wagmi", () => {
  const answer = async <T,>(value: T) => {
    if (chain.down) throw new Error("node down");
    return value;
  };
  const client = {
    getBytecode: ({ address }: { address: string }) => (chain.asked.push(address), answer(chain.code)),
    readContract: () => Promise.reject(new Error("the list of add-ons is read by useSbtAddons only")),
  };
  return { useChainId: () => 84532, usePublicClient: () => client };
});

import { useHasTokenDeployer, useInstalledTokens, useTokenCheck } from "../../../hooks/useCommunityToken";

const render = <T,>(hook: () => T) => {
  const client = new QueryClient();
  return renderHook(hook, { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> }).result;
};

beforeEach(() => {
  chain.down = false;
  chain.code = "0x6000";
  chain.asked = [];
  addons.value = { data: [] };
  addons.asked = [];
});

describe("community token hooks (SHI-330)", () => {
  it("finds the tokens in the list of add-ons that the Add-ons panel also uses", async () => {
    const refetch = vi.fn();
    addons.value = { data: [TOKEN], refetch };
    const result = render(() => useInstalledTokens(SBT));
    await waitFor(() => expect(result.current.data).toEqual([]));
    expect(addons.asked.at(-1)).toBe(SBT);
    expect(chain.asked).toEqual([TOKEN]);
    void result.current.refetch();
    expect(refetch).toHaveBeenCalledOnce();
  });

  it.each([
    ["the list of add-ons", () => (addons.value = { data: undefined, isError: true })],
    ["the code of an add-on", () => ((addons.value = { data: [TOKEN] }), (chain.down = true))],
  ])("tells no token from a failed read of %s", async (_name, arrange) => {
    arrange();
    const result = render(() => useInstalledTokens(SBT));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it("checks a new address again until the node has its code, and shows it as checking meanwhile", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    chain.code = undefined;
    const result = render(() => useTokenCheck(TOKEN, { sbt: SBT, accessManager: AM }));
    await waitFor(() => expect(chain.asked.length).toBe(1));
    expect(result.current.isFetching).toBe(true);
    expect(result.current.data).toBeUndefined();
    chain.code = "0x6000";
    await vi.advanceTimersByTimeAsync(5000);
    await waitFor(() => expect(result.current.data).toEqual({ problems: ["code"], token: null }));
    expect(chain.asked.length).toBe(2);
    vi.useRealTimers();
  });

  it("checks only a given address", async () => {
    const community = { sbt: SBT, accessManager: AM } as const;
    const result = render(() => useTokenCheck(TOKEN, community));
    await waitFor(() => expect(result.current.data).toEqual({ problems: ["code"], token: null }));
    chain.asked = [];
    expect(render(() => useTokenCheck(null, community)).current.data).toBeUndefined();
    expect(chain.asked).toEqual([]);
  });

  it.each([
    ["has", "0x6000", true],
    ["does not have", undefined, false],
    ["has an empty account instead of", "0x", false],
  ])("says when the network %s the contract that creates tokens", async (_name, code, expected) => {
    chain.code = code;
    const result = render(() => useHasTokenDeployer());
    await waitFor(() => expect(result.current.data).toBe(expected));
    expect(chain.asked).toEqual(["0x4e59b44847b379578588920cA78FbF26c0B4956C"]);
  });
});
