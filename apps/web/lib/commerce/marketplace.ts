/** Mirrors Marketplace.DISPUTE_WINDOW (3 days). */
export const DISPUTE_WINDOW_SECONDS = 3 * 24 * 3600;
const BPS = 10_000n;

export type OrderStatus = "escrowed" | "fulfilled" | "disputed" | "settled" | "refunded" | "cancelled";

export type OfferDto = {
  id: string;
  offerId: string;
  seller: string;
  kind: number;
  productContract: string;
  productId: string;
  active: boolean;
  basePrice: string | null;
};

export type OrderDto = {
  id: string;
  orderId: string;
  offerId: string;
  buyer: string;
  seller: string;
  paymentToken: string;
  amount: string;
  status: OrderStatus;
  disputeId: string | null;
  /** Cancelled orders only: the part returned to the buyer / paid to the seller. */
  refundAmount?: string | null;
  sellerAmount?: string | null;
  createdAt: string;
  fulfilledAt: string | null;
  settledAt: string | null;
};

export type OrdersResponse = {
  communityId: number;
  summary: {
    counts: Record<OrderStatus, number>;
    settledVolume: string;
    refundedVolume: string;
    /** Housing cancellations: amount returned to buyers / paid to sellers. */
    cancelledRefundVolume: string;
    cancelledSellerVolume: string;
    openEscrow: string;
  };
  orders: OrderDto[];
};

export function discountedPrice(base: bigint, discountBps: bigint): bigint {
  return (base * (BPS - discountBps)) / BPS;
}

export type PricedOffer = {
  acceptCommunityToken: boolean;
  acceptStablecoin: boolean;
  communityTokenDiscountBps: bigint;
  stablecoin: string;
  basePrice: bigint;
};

export type PaymentOption = { token: string; kind: "community-token" | "stablecoin"; price: bigint };

/** Same pricing rule as Marketplace._calculatePrice for GENERIC offers. */
export function paymentOptions(offer: PricedOffer, communityToken: string): PaymentOption[] {
  const out: PaymentOption[] = [];
  if (offer.acceptCommunityToken) out.push({ token: communityToken, kind: "community-token", price: discountedPrice(offer.basePrice, offer.communityTokenDiscountBps) });
  if (offer.acceptStablecoin) out.push({ token: offer.stablecoin, kind: "stablecoin", price: offer.basePrice });
  return out;
}

export function disputeDeadline(fulfilledAtSeconds: number): number {
  return fulfilledAtSeconds + DISPUTE_WINDOW_SECONDS;
}

export type OrderAction = "fulfill" | "dispute" | "settle";

export function orderActions(input: { status: OrderStatus; isBuyer: boolean; isSeller: boolean; canOpenDispute: boolean; canSettle: boolean }): OrderAction[] {
  const out: OrderAction[] = [];
  if (input.status === "escrowed" && input.isSeller) out.push("fulfill");
  if (input.status === "fulfilled" && input.isBuyer && input.canOpenDispute) out.push("dispute");
  // Marketplace.settleOrder is seller-only (reverts OnlySeller).
  if (input.status === "fulfilled" && input.isSeller && input.canSettle) out.push("settle");
  return out;
}
