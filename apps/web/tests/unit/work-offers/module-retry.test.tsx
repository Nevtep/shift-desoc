import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MODULE } from "./helpers";

const modulesRefetch = vi.hoisted(() => vi.fn());
vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ address: undefined }),
  usePublicClient: () => ({ readContract: vi.fn() }),
}));
vi.mock("../../../app/providers", () => ({ useApiBaseUrl: () => "http://api" }));
vi.mock("../../../hooks/useMembers", () => ({ useIsMember: () => ({ isMember: null }) }));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ modules: null, isLoading: false, isError: true, refetch: modulesRefetch }),
}));

import { usePublishContext } from "../../../hooks/usePublishOffer";
import { useOfferState } from "../../../hooks/useWorkOffers";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
);

beforeEach(() => modulesRefetch.mockReset());

describe("work-offer Retry after a failed read of the community modules (SHI-358)", () => {
  it("publish an offer: Retry reads the modules again", async () => {
    const { result } = renderHook(() => usePublishContext(1, MODULE), { wrapper });
    expect(result.current.isError).toBe(true);
    await act(async () => void result.current.refetch());
    expect(modulesRefetch).toHaveBeenCalledTimes(1);
  });

  it("offer detail: Retry reads the modules again", async () => {
    const { result } = renderHook(() => useOfferState(1, MODULE, 1n, true), { wrapper });
    expect(result.current.isError).toBe(true);
    await act(async () => void result.current.refetch());
    expect(modulesRefetch).toHaveBeenCalledTimes(1);
  });
});
