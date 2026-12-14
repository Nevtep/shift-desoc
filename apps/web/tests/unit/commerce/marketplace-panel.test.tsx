import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const MARKET = "0x00000000000000000000000000000000000000b1";
const TOKEN = "0x00000000000000000000000000000000000000c1";
const ME = "0x00000000000000000000000000000000000000a1";
const SELLER = "0x00000000000000000000000000000000000000e5";
const OTHER = "0x00000000000000000000000000000000000000f6";

const offers = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>>, orders: null as unknown }));

const chain = vi.hoisted(() => ({
  account: { address: "0x00000000000000000000000000000000000000a1" },
  write: { writeContractAsync: () => Promise.resolve("0x") },
  client: {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "getOffer") return { basePrice: 2_500_000n, active: true, kind: 0 };
      if (functionName === "canOpenDispute") return false;
      if (functionName === "canSettle") return true;
      return 0n;
    },
  },
  modules: { modules: { marketplace: "0x00000000000000000000000000000000000000b1", communityToken: "0x00000000000000000000000000000000000000c1" } },
  token: { status: "ready", state: { decimals: 6, symbol: "CT" } },
}));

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
const summary = { counts: {}, settledVolume: "0", refundedVolume: "0", cancelledRefundVolume: "0", cancelledSellerVolume: "0", openEscrow: "0" };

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
});
