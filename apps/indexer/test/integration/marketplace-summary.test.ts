import { describe, expect, it } from "vitest";

import { summarizeOrders, type OrderRow } from "../../src/commerce/marketplace";

const order = (status: OrderRow["status"], amount: bigint): OrderRow => ({ status, amount });

describe("marketplace projection helpers", () => {
  it("counts orders per status and sums settled and refunded volume", () => {
    const s = summarizeOrders([order("escrowed", 10n), order("fulfilled", 20n), order("settled", 30n), order("settled", 5n), order("refunded", 7n), order("disputed", 9n)]);
    expect(s.counts).toEqual({ escrowed: 1, fulfilled: 1, disputed: 1, settled: 2, refunded: 1 });
    expect(s.settledVolume).toBe(35n);
    expect(s.refundedVolume).toBe(7n);
    expect(s.openEscrow).toBe(39n);
  });
});
