export type OrderStatus = "escrowed" | "fulfilled" | "disputed" | "settled" | "refunded" | "cancelled";

export type OrderRow = {
  status: OrderStatus;
  amount: bigint;
  /** Cancelled orders only: the part returned to the buyer. */
  refundAmount?: bigint | null;
  /** Cancelled orders only: the part routed to the community. */
  routedAmount?: bigint | null;
};

export type OrderSummary = {
  counts: Record<OrderStatus, number>;
  settledVolume: bigint;
  refundedVolume: bigint;
  /** Cancelled housing orders: the amount returned to buyers. */
  cancelledRefundVolume: bigint;
  /** Cancelled housing orders: the amount routed to the community. */
  cancelledRoutedVolume: bigint;
  /** Funds still held in escrow (escrowed + fulfilled + disputed). Cancelled orders hold nothing. */
  openEscrow: bigint;
};

export function summarizeOrders(orders: OrderRow[]): OrderSummary {
  const out: OrderSummary = {
    counts: { escrowed: 0, fulfilled: 0, disputed: 0, settled: 0, refunded: 0, cancelled: 0 },
    settledVolume: 0n,
    refundedVolume: 0n,
    cancelledRefundVolume: 0n,
    cancelledRoutedVolume: 0n,
    openEscrow: 0n,
  };
  for (const o of orders) {
    out.counts[o.status] += 1;
    if (o.status === "settled") out.settledVolume += o.amount;
    else if (o.status === "refunded") out.refundedVolume += o.amount;
    else if (o.status === "cancelled") {
      out.cancelledRefundVolume += o.refundAmount ?? 0n;
      out.cancelledRoutedVolume += o.routedAmount ?? 0n;
    } else out.openEscrow += o.amount;
  }
  return out;
}

/**
 * Order status after a dispute event. The contract restores `fulfilled` when governance cancels a dispute
 * (`OrderDisputeCancelled`); on a ruling the settle/refund/cancel event is emitted before `OrderDisputeResolved`,
 * so a status that already left `disputed` is never overwritten.
 */
export function nextOrderStatusAfterDispute(current: OrderStatus, event: "cancelled" | "resolved"): OrderStatus {
  if (current !== "disputed") return current;
  return event === "cancelled" ? "fulfilled" : current;
}
