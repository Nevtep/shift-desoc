import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { decodeFunctionData, encodeFunctionResult, type Abi } from "viem";

vi.unmock("wagmi");
import { WagmiProvider, createConfig, custom } from "wagmi";
import { baseSepolia } from "wagmi/chains";

import sbtArtifact from "../../../abis/ValuableActionSBT.json";
import { useSbtAddons } from "../../../hooks/useSbtAddons";

const SBT = "0x00000000000000000000000000000000000000b7";
const TOKEN = "0x00000000000000000000000000000000000000C1";
const ABI = sbtArtifact.abi as Abi;

describe("useSbtAddons (SHI-330)", () => {
  it("is one list for every panel: a refresh after an add or a removal in one updates the other", async () => {
    const chain = { addons: [] as string[], reads: 0 };
    const provider = {
      request: async ({ method, params }: { method: string; params?: Array<{ data: `0x${string}` }> }) => {
        if (method === "eth_chainId") return `0x${baseSepolia.id.toString(16)}`;
        if (method === "eth_call" && decodeFunctionData({ abi: ABI, data: params![0]!.data }).functionName === "addons") {
          chain.reads += 1;
          return encodeFunctionResult({ abi: ABI, functionName: "addons", result: chain.addons });
        }
        throw new Error(`unexpected ${method}`);
      },
    };
    const config = createConfig({ chains: [baseSepolia], batch: { multicall: false }, transports: { [baseSepolia.id]: custom(provider as never) } });
    const refresh: { current?: () => unknown } = {};
    function Panel({ name }: { name: string }) {
      const addons = useSbtAddons(SBT);
      if (name === "a") refresh.current = addons.refetch;
      return <p data-testid={name}>{addons.data?.join() ?? "none"}</p>;
    }
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WagmiProvider config={config} reconnectOnMount={false}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
      </WagmiProvider>
    );
    render(<><Panel name="a" /><Panel name="b" /></>, { wrapper });
    await waitFor(() => expect(screen.getByTestId("b").textContent).toBe(""));
    expect(chain.reads).toBe(1);
    chain.addons = [TOKEN];
    await act(async () => void (await refresh.current!()));
    await waitFor(() => expect(screen.getByTestId("b").textContent).toBe(TOKEN));
    expect(chain.reads).toBe(2);
  });
});
