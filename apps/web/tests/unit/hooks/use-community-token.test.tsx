import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SBT = "0x00000000000000000000000000000000000000b7";
const AM = "0x00000000000000000000000000000000000000a2";
const TOKEN = "0x00000000000000000000000000000000000000c1";
const ALICE = "0x00000000000000000000000000000000000000d1";
const chain = vi.hoisted(() => ({ down: false, calls: [] as string[], answers: {} as Record<string, (args?: unknown[]) => unknown> }));

vi.mock("wagmi", () => {
  const client = {
    getBytecode: async () => "0x6000",
    readContract: async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
      if (chain.down) throw new Error("node down");
      chain.calls.push(functionName);
      return chain.answers[functionName]!(args);
    },
  };
  return { useChainId: () => 84532, usePublicClient: () => client };
});

import { useInstalledTokens, useTokenCheck, useTokenState } from "../../../hooks/useCommunityToken";

const render = <T,>(hook: () => T) => {
  const client = new QueryClient();
  return renderHook(hook, { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
};

beforeEach(() => {
  chain.down = false;
  chain.calls = [];
  chain.answers = {
    addons: () => [],
    name: () => "Harvest",
    symbol: () => "HRV",
    totalSupply: () => 9n,
    balanceOf: () => 4n,
    amountOf: (args) => (args![0] === 3n ? 25n : 0n),
  };
});

describe("community token hooks (SHI-330)", () => {
  it("tells no token from a failed read, also when an earlier read had worked", async () => {
    const { result } = render(() => useInstalledTokens(SBT));
    await waitFor(() => expect(result.current.tokens).toEqual([]));
    chain.down = true;
    void result.current.refetch();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.tokens).toBeUndefined();
  });

  it("checks only a given address, and a contract with other code is a problem", async () => {
    const { result } = render(() => useTokenCheck(TOKEN, { sbt: SBT, accessManager: AM }));
    await waitFor(() => expect(result.current.check).toEqual({ problems: ["code"], token: null }));
    const none = render(() => useTokenCheck(null, { sbt: SBT, accessManager: AM }));
    expect(none.result.current.check).toBeUndefined();
  });

  it("reads the supply, the amount of each action and the balance of a connected member", async () => {
    const { result } = render(() => useTokenState(TOKEN, ALICE, [3, 4]));
    await waitFor(() => expect(result.current.state).toBeDefined());
    expect(result.current.state).toMatchObject({ name: "Harvest", symbol: "HRV", supply: 9n, balance: 4n });
    expect([...result.current.state!.amounts]).toEqual([[3, 25n], [4, 0n]]);
  });

  it("does not invent a balance without a wallet", async () => {
    const { result } = render(() => useTokenState(TOKEN, undefined, []));
    await waitFor(() => expect(result.current.state?.balance).toBeNull());
    expect(chain.calls).not.toContain("balanceOf");
  });
});
