import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockWagmiHooks, renderWithProviders } from "../utils";

const read = vi.hoisted(() => ({
  value: { modules: null as Record<string, string> | null, isLoading: false, isFetching: false, isError: true, error: null, refetch: vi.fn() },
}));
vi.mock("../../../hooks/useCommunityModules", async (original) => ({
  ...(await original<object>()),
  useCommunityModules: () => read.value,
}));
vi.mock("../../../hooks/useTreasuryCustody", () => ({ useTreasuryCustody: () => ({ data: null }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import { DirectProposalCreateContainer } from "../../../components/governance/direct-proposal-create.container";
import { getModuleReadI18n } from "../../../lib/i18n-module-read";

const MISSING = "Governor module is missing for this community.";
const mr = getModuleReadI18n();
const submit = () => fireEvent.click(screen.getAllByRole("button").find((b) => /create|crear|submit|enviar/i.test(b.textContent ?? "") && !/retry|reintentar/i.test(b.textContent ?? ""))!);

beforeEach(() => mockWagmiHooks({ connected: true }));

describe("direct proposal submit while the modules are unknown (SHI-358)", () => {
  it("a failed read says so with Retry, never that the Governor is missing", async () => {
    read.value = { modules: null, isLoading: false, isFetching: false, isError: true, error: null, refetch: vi.fn() };
    renderWithProviders(<DirectProposalCreateContainer communityId={1} />);
    submit();
    await waitFor(() => expect(screen.getByText(mr.failed)).toBeTruthy());
    expect(screen.queryByText(MISSING)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: mr.retry }));
    expect(read.value.refetch).toHaveBeenCalledTimes(1);
  });

  it("a community without a Governor keeps today's text", async () => {
    read.value = { modules: {}, isLoading: false, isFetching: false, isError: false, error: null, refetch: vi.fn() };
    renderWithProviders(<DirectProposalCreateContainer communityId={1} />);
    submit();
    expect(await screen.findByText(MISSING)).toBeTruthy();
  });
});
