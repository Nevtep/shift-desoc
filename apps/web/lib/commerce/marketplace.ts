import { formatUnits } from "viem";

/** Mirrors Marketplace.DISPUTE_WINDOW (3 days). */
export const DISPUTE_WINDOW_SECONDS = 3 * 24 * 3600;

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

/** Offer price in the community token (the only payment token), with the token's own on-chain decimals. */
export function formatOfferPrice(price: bigint, decimals: number): string {
  return formatUnits(price, decimals);
}

export type OrderPaymentKind = "community-token" | "legacy" | "unknown";

/** Orders created before the single-token model may carry another payment token: they stay readable. */
export function describeOrderPayment(paymentToken: string, communityToken: string | undefined): OrderPaymentKind {
  if (!communityToken) return "unknown";
  return paymentToken.toLowerCase() === communityToken.toLowerCase() ? "community-token" : "legacy";
}

export function disputeDeadline(fulfilledAtSeconds: number): number {
  return fulfilledAtSeconds + DISPUTE_WINDOW_SECONDS;
}

export type OrderAction = "fulfill" | "dispute" | "settle";

export function orderActions(input: { status: OrderStatus; isBuyer: boolean; isSeller: boolean; isConnected: boolean; canOpenDispute: boolean; canSettle: boolean }): OrderAction[] {
  const out: OrderAction[] = [];
  if (input.status === "escrowed" && input.isSeller) out.push("fulfill");
  if (input.status === "fulfilled" && input.isBuyer && input.canOpenDispute) out.push("dispute");
  // SHI-290: settleOrder is permissionless once the dispute window passed (canSettle is the on-chain truth).
  if (input.status === "fulfilled" && input.isConnected && input.canSettle) out.push("settle");
  return out;
}
