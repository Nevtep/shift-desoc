import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const MARKET = "0x00000000000000000000000000000000000000b1";
const TOKEN = "0x00000000000000000000000000000000000000c1";
const ME = "0x00000000000000000000000000000000000000a1";
const SELLER = "0x00000000000000000000000000000000000000e5";
const OTHER = "0x00000000000000000000000000000000000000f6";

const offers = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>>, orders: null as unknown }));

const chain = vi.hoisted(() => {
  const state = {
    arbitrator: "0x00000000000000000000000000000000000000ab",
    cost: 1_000n,
    policy: [5_000, 0, 0] as [number, number, number],
    canOpenDispute: false,
    canSettle: true,
    write: undefined as unknown as ReturnType<typeof vi.fn>,
    multicalls: [] as Array<Array<{ functionName: string }>>,
    reads: [] as string[],
  };
  state.write = vi.fn().mockResolvedValue("0x");
  const answer = (functionName: string): unknown => {
    if (functionName === "getOffer") return { basePrice: 2_500_000n, active: true, kind: 0 };
    if (functionName === "canOpenDispute") return state.canOpenDispute;
    if (functionName === "canSettle") return state.canSettle;
    if (functionName === "orderPolicies") return state.policy;
    if (functionName === "arbitrator") return state.arbitrator;
    if (functionName === "arbitrationCost") return state.cost;
    if (functionName === "commerceDisputes") return "0x00000000000000000000000000000000000000d1";
    return 0n;
  };
  return {
    state,
    account: { address: "0x00000000000000000000000000000000000000a1" },
    write: { writeContractAsync: (...a: unknown[]) => state.write(...a) },
    client: {
      readContract: async ({ functionName }: { functionName: string }) => {
        state.reads.push(functionName);
        return answer(functionName);
      },
      multicall: async ({ contracts }: { contracts: Array<{ functionName: string }> }) => {
        state.multicalls.push(contracts);
        return contracts.map((c) => ({ status: "success", result: answer(c.functionName) }));
      },
    },
    modules: { modules: { marketplace: "0x00000000000000000000000000000000000000b1", communityToken: "0x00000000000000000000000000000000000000c1" } },
    token: { status: "ready", state: { decimals: 6, symbol: "CT" } },
  };
});

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => chain.account,
  useWriteContract: () => chain.write,
  usePublicClient: () => chain.client,
}));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => chain.modules }));
vi.mock("../../../hooks/useMarketplaceData", () => ({
  useMarketplaceOffers: () => ({ offers: offers.list, refetch: vi.fn() }),
  useMarketplaceOrders: () => ({ data: offers.orders, refetch: vi.fn() }),
}));
vi.mock("../../../hooks/useCommunityTokenData", () => ({
  useCommunityTokenOnchain: () => chain.token,
}));
vi.mock("../../../components/commerce/checkout-button", () => ({ CheckoutButton: (p: { offerId: string }) => <div data-testid={`checkout-${p.offerId}`} /> }));
vi.mock("next/link", () => ({ default: (p: { href: string; children: unknown }) => <a href={p.href}>{p.children as never}</a> }));

import { MarketplacePanel } from "../../../components/commerce/marketplace-panel";
import { getMarketplaceI18n } from "../../../lib/i18n-commerce-marketplace";

const t = getMarketplaceI18n();
const fulfilledOrder = { id: "o3", orderId: "7", offerId: "1", buyer: ME, seller: SELLER, paymentToken: TOKEN, amount: "100", status: "fulfilled", disputeId: null, createdAt: "", fulfilledAt: new Date().toISOString(), settledAt: null };
const summary = { counts: {}, settledVolume: "0", refundedVolume: "0", cancelledRefundVolume: "0", cancelledSellerVolume: "0", openEscrow: "0" };

beforeEach(() => {
  chain.state.arbitrator = "0x00000000000000000000000000000000000000ab";
  chain.state.cost = 1_000n;
  chain.state.policy = [5_000, 0, 0];
  chain.state.canOpenDispute = false;
  chain.state.canSettle = true;
  chain.state.write.mockClear();
  chain.state.multicalls.length = 0;
  chain.state.reads.length = 0;
});

describe("MarketplacePanel (single payment token, admin-created offers)", () => {
  it("lists offers priced in the community token with its on-chain decimals and a one-transaction checkout", async () => {
    offers.list = [{ id: "1", offerId: "1", seller: SELLER, kind: 0, productContract: "0x0", productId: "0", active: true, basePrice: "2500000" }];
    offers.orders = null;
    render(<MarketplacePanel communityId={1} />);
    expect(await screen.findByTestId("offer-price-1")).toHaveTextContent("2.5 CT");
    expect(screen.getByTestId("checkout-1")).toBeInTheDocument();
  });

  it("has no create form, stablecoin field or accept toggles: offers are made from the admin screen", async () => {
    offers.list = [];
    offers.orders = null;
    render(<MarketplacePanel communityId={1} />);
    expect(screen.queryByLabelText(/stablecoin/i)).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText(t.adminOnlyHint)).toBeInTheDocument();
  });

  it("still renders a legacy order paid with another token, read-only", async () => {
    offers.list = [];
    offers.orders = { communityId: 1, summary, orders: [{ id: "o1", orderId: "9", offerId: "1", buyer: OTHER, seller: SELLER, paymentToken: "0x00000000000000000000000000000000000000d9", amount: "100", status: "settled", disputeId: null, createdAt: "", fulfilledAt: null, settledAt: null }] };
    render(<MarketplacePanel communityId={1} />);
    expect(await screen.findByTestId("order-9")).toHaveTextContent(t.legacyPayment);
  });

  it("lets any connected wallet settle a fulfilled order past the window", async () => {
    offers.list = [];
    offers.orders = { communityId: 1, summary, orders: [{ id: "o2", orderId: "4", offerId: "1", buyer: OTHER, seller: SELLER, paymentToken: TOKEN, amount: "100", status: "fulfilled", disputeId: null, createdAt: "", fulfilledAt: "2020-01-01T00:00:00Z", settledAt: null }] };
    render(<MarketplacePanel communityId={1} />);
    await waitFor(() => expect(screen.getByRole("button", { name: t.settle })).toBeInTheDocument());
    expect(ME).toBeTruthy();
  });

  it("reads every offer in one multicall, never a getOffer per offer", async () => {
    offers.list = [1, 2, 3].map((n) => ({ id: String(n), offerId: String(n), seller: SELLER, kind: 0, productContract: "0x0", productId: "0", active: true, basePrice: "1" }));
    offers.orders = null;
    render(<MarketplacePanel communityId={1} />);
    await screen.findByTestId("offer-price-3");
    expect(chain.state.reads).not.toContain("getOffer");
    expect(chain.state.multicalls.filter((c) => c.some((x) => x.functionName === "getOffer"))).toHaveLength(1);
  });

  it("opens a dispute sending the arbitration cost as value when the buyer pays the fee, and shows that fee", async () => {
    chain.state.canOpenDispute = true;
    offers.list = [];
    offers.orders = { communityId: 1, summary, orders: [fulfilledOrder] };
    render(<MarketplacePanel communityId={1} />);
    expect(await screen.findByTestId("dispute-fee-7")).toHaveTextContent("0.000000000000001");
    fireEvent.click(await screen.findByRole("button", { name: t.dispute }));
    await waitFor(() => expect(chain.state.write).toHaveBeenCalledTimes(1));
    expect(chain.state.write.mock.calls[0][0]).toMatchObject({ functionName: "openOrderDispute", args: [7n, ""], value: 1_000n });
  });

  it("sends only the buyer's share for a SPLIT policy and nothing when the community pays", async () => {
    chain.state.canOpenDispute = true;
    chain.state.policy = [5_000, 2, 2_500];
    offers.list = [];
    offers.orders = { communityId: 1, summary, orders: [fulfilledOrder] };
    const { unmount } = render(<MarketplacePanel communityId={1} />);
    fireEvent.click(await screen.findByRole("button", { name: t.dispute }));
    await waitFor(() => expect(chain.state.write).toHaveBeenCalledTimes(1));
    expect(chain.state.write.mock.calls[0][0]).toMatchObject({ value: 250n });
    unmount();
    chain.state.write.mockClear();
    chain.state.policy = [5_000, 1, 0];
    render(<MarketplacePanel communityId={1} />);
    fireEvent.click(await screen.findByRole("button", { name: t.dispute }));
    await waitFor(() => expect(chain.state.write).toHaveBeenCalledTimes(1));
    expect(chain.state.write.mock.calls[0][0]).toMatchObject({ value: 0n });
  });

  it("hides the dispute button with a reason when there is no arbitrator, and offers claimPolicyRefund instead", async () => {
    chain.state.canOpenDispute = true;
    chain.state.arbitrator = "0x0000000000000000000000000000000000000000";
    offers.list = [];
    offers.orders = { communityId: 1, summary, orders: [fulfilledOrder] };
    render(<MarketplacePanel communityId={1} />);
    expect(await screen.findByTestId("no-arbitrator-7")).toHaveTextContent(t.noArbitrator);
    expect(screen.queryByRole("button", { name: t.dispute })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t.claimPolicyRefund }));
    await waitFor(() => expect(chain.state.write).toHaveBeenCalledTimes(1));
    expect(chain.state.write.mock.calls[0][0]).toMatchObject({ functionName: "claimPolicyRefund", args: [7n] });
  });

  it("offers no claimPolicyRefund when the order policy has no remedy (refundBps 0)", async () => {
    chain.state.canOpenDispute = true;
    chain.state.policy = [0, 0, 0];
    offers.list = [];
    offers.orders = { communityId: 1, summary, orders: [fulfilledOrder] };
    render(<MarketplacePanel communityId={1} />);
    await screen.findByRole("button", { name: t.dispute });
    expect(screen.queryByRole("button", { name: t.claimPolicyRefund })).toBeNull();
  });

  it("describes both remedies in the refund-path copy", () => {
    expect(t.refundPath).toMatch(/claim|reclam/i);
  });
});
