export type OrderStatus = "escrowed" | "fulfilled" | "disputed" | "settled" | "refunded";

export type OrderRow = { status: OrderStatus; amount: bigint };

export type OrderSummary = {
  counts: Record<OrderStatus, number>;
  settledVolume: bigint;
  refundedVolume: bigint;
  /** Funds still held in escrow (escrowed + fulfilled + disputed). */
  openEscrow: bigint;
};

export function summarizeOrders(orders: OrderRow[]): OrderSummary {
  const out: OrderSummary = {
    counts: { escrowed: 0, fulfilled: 0, disputed: 0, settled: 0, refunded: 0 },
    settledVolume: 0n,
    refundedVolume: 0n,
    openEscrow: 0n,
  };
  for (const o of orders) {
    out.counts[o.status] += 1;
    if (o.status === "settled") out.settledVolume += o.amount;
    else if (o.status === "refunded") out.refundedVolume += o.amount;
    else out.openEscrow += o.amount;
  }
  return out;
}
