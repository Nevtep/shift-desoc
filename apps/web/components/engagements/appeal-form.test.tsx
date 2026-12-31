import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EngagementLifecycle } from "./engagement-lifecycle";
import { LOCALE_COOKIE_KEY } from "../../lib/i18n";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { fixtures } from "../../tests/unit/mocks/fixtures";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { ENGAGEMENTS, NO_PROVIDER, juryChain, revert, who } from "../../tests/unit/mocks/jury-chain";
import { buildMockedHooks } from "../../tests/unit/mocks/wagmiMock";
import { server } from "../../tests/unit/server";
import { mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";

const participant = fixtures.engagement.participant as `0x${string}`;
const GWEI = 1_000_000_000n;
const h = vi.hoisted(() => ({ client: null as unknown, write: vi.fn() }));

vi.mock("wagmi", async () => ({
  ...(await vi.importActual<typeof import("wagmi")>("wagmi")),
  useAccount: () => buildMockedHooks().account,
  useChainId: () => buildMockedHooks().chainId,
  useChains: () => buildMockedHooks().chains.map((chain) => ({ ...chain, nativeCurrency: { name: "Coin", symbol: "COIN", decimals: 18 } })),
  useReadContract: () => ({ data: undefined, isLoading: false, isError: false }),
  useWriteContract: () => ({ writeContractAsync: h.write }),
  usePublicClient: () => h.client
}));
vi.mock("../../hooks/useCommunityModules", async (original) => ({
  ...(await original<typeof import("../../hooks/useCommunityModules")>()),
  useCommunityModules: () => ({ modules: { engagementsManager: ENGAGEMENTS } })
}));

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const until = (resolvedAt: string) => new Date(new Date(resolvedAt).getTime() + 7 * DAY).toLocaleString();
const show = (resolvedAt: string | null = daysAgo(1), appeals: unknown[] = []) =>
  renderWithProviders(<EngagementLifecycle engagement={{ ...fixtures.engagement, status: "REJECTED", resolvedAt }} appeals={appeals as never} />);
const reads = { getEligibleVerifiers: [[1, 2, 3, 4, 5].map(who), []], getEngagementJurors: [who(1), who(2)] };

beforeEach(() => {
  h.client = juryChain(reads);
  h.write.mockReset().mockResolvedValue("0xappeal");
  mockWagmiHooks({ connected: true, address: participant, chainId: 84532 });
});
afterEach(() => {
  document.cookie = `${LOCALE_COOKIE_KEY}=; max-age=0`;
});

describe.each(["es", "en"] as const)("appeal form in %s", (locale) => {
  const all = getEngagementsUiI18n(locale);
  const t = all.lifecycle;
  const price = all.juryPrice;
  beforeEach(() => {
    document.cookie = `${LOCALE_COOKIE_KEY}=${locale}; path=/`;
  });
  const button = () => screen.findByRole("button", { name: t.submitAppeal });

  it("shows until when, the price in the network's currency, and pays for the new panel", async () => {
    const resolvedAt = daysAgo(1);
    show(resolvedAt);
    expect(screen.getByText(t.appealUntil(until(resolvedAt)))).toBeInTheDocument();
    expect(await screen.findByText(price.price("0.000001 COIN"))).toBeInTheDocument();
    expect(screen.getByText(price.payment("0.000002 COIN"))).toBeInTheDocument();
    expect(await button()).toBeDisabled();
    await userEvent.type(screen.getByLabelText(t.appealReason), " Please re-review ");
    await userEvent.click(await button());
    await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
    expect(h.write.mock.calls[0][0]).toMatchObject({
      address: ENGAGEMENTS, functionName: "submitAppeal", args: [50n, "Please re-review"], value: 2_000n * GWEI, maxFeePerGas: 2n * GWEI
    });
    expect(await screen.findByText(t.appealSubmitted("0xappeal"))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t.submitAppeal })).toBeNull();
  });

  it("too few verifiers, without the participant or the original jury: it cannot be sent", async () => {
    h.client = juryChain({ ...reads, getEligibleVerifiers: [[who(1), who(2), who(3), who(4), participant.toUpperCase().replace("0X", "0x")], []] });
    show();
    expect(await screen.findByText(price.fewAppealVerifiers(3, 2), { exact: false })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(t.appealReason), "x");
    expect(await button()).toBeDisabled();
  });

  it("the time is over: no form", () => {
    const resolvedAt = daysAgo(8);
    show(resolvedAt);
    expect(screen.getByText(t.appealOver(until(resolvedAt)))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t.submitAppeal })).toBeNull();
  });

  it("says why the contract refuses, and sends nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = juryChain(reads);
    client.estimateContractGas.mockRejectedValue(revert("AppealWindowClosed"));
    h.client = client;
    show();
    await screen.findByText(price.price("0.000001 COIN"));
    await userEvent.type(screen.getByLabelText(t.appealReason), "x");
    await userEvent.click(await button());
    expect(await screen.findByRole("alert")).toHaveTextContent(all.juryErrors.AppealWindowClosed);
    expect(h.write).not.toHaveBeenCalled();
  });
});

describe("appeal form", () => {
  it("is not offered again: the contract takes one appeal per engagement", async () => {
    server.use(http.get(`${apiBaseUrl}/communities/${fixtures.engagement.communityId}/appeals/9`, () => HttpResponse.json({ appealId: 9, jurors: [] })));
    show(daysAgo(1), [{ id: "1:9", appealId: 9, engagementId: 50, status: "REJECTED", reason: "r", submittedAt: daysAgo(1), txHash: "0x1" }]);
    await screen.findByText("r");
    expect(screen.queryByRole("button", { name: /Submit appeal/i })).toBeNull();
    expect(screen.queryByText(/You can appeal until/i)).toBeNull();
  });

  it("is only for the participant", () => {
    mockWagmiHooks({ connected: true, address: who(60) });
    show();
    expect(screen.queryByRole("button", { name: /Submit appeal/i })).toBeNull();
  });

  it("without a provider nothing can be appealed", async () => {
    h.client = juryChain({ ...reads, juryRandomness: NO_PROVIDER });
    show();
    expect(await screen.findByText(/has not set a provider of random numbers/i)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Appeal reason/i), "x");
    expect(screen.getByRole("button", { name: /Submit appeal/i })).toBeDisabled();
  });
});
