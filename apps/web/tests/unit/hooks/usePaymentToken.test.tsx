import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const TOKEN = "0x00000000000000000000000000000000000000c2";
const USDC = "0x00000000000000000000000000000000000000c1";
const state = vi.hoisted(() => ({ chainId: 84532, decimals: 6 }));

vi.mock("wagmi", () => ({
  useChainId: () => state.chainId,
  usePublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "usdc" ? USDC : functionName === "decimals" ? state.decimals : "USDC",
  }),
}));

import { usePaymentToken } from "../../../hooks/usePaymentToken";

describe("usePaymentToken", () => {
  it("does not reuse another chain's decimals for a token at the same address", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result, rerender } = renderHook(() => usePaymentToken(TOKEN), { wrapper });
    await waitFor(() => expect(result.current.decimals).toBe(6));

    state.chainId = 8453;
    state.decimals = 18;
    rerender();
    await waitFor(() => expect(result.current.decimals).toBe(18));
  });
});
