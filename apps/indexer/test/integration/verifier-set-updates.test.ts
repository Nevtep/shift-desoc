import { describe, expect, it } from "vitest";

import { buildSetUpdatesResponse } from "../../src/verifiers/elections";

const ev = (id: string, kind: string, block: number, extra: Record<string, unknown> = {}) => ({
  id, communityId: 3, verifier: null, kind, amount: null, oldPower: null, newPower: null,
  verifierCount: 5n, totalPower: 500n, reasonCid: "bafyReason", txHash: `0x${id}`, logIndex: 0,
  blockNumber: BigInt(block), occurredAt: new Date(Date.UTC(2026, 0, block)), ...extra,
});

describe("buildSetUpdatesResponse", () => {
  it("keeps only SET_UPDATED events, newest first, with count and total power", () => {
    const res = buildSetUpdatesResponse(3, [
      ev("a", "SET_UPDATED", 1, { verifierCount: 3n, totalPower: 300n }),
      ev("b", "GRANTED", 2, { verifier: "0xabc" }),
      ev("c", "SET_UPDATED", 5),
    ] as any);
    expect(res.items.map((i) => i.id)).toEqual(["c", "a"]);
    expect(res.items[0]).toMatchObject({ verifierCount: 5n, totalPower: 500n, reasonCid: "bafyReason", blockNumber: 5n });
  });

  it("marks only the newest update as current and reports the previous count delta", () => {
    const res = buildSetUpdatesResponse(3, [
      ev("a", "SET_UPDATED", 1, { verifierCount: 3n }),
      ev("c", "SET_UPDATED", 5, { verifierCount: 5n }),
    ] as any);
    expect(res.items[0]).toMatchObject({ current: true, countDelta: 2 });
    expect(res.items[1]).toMatchObject({ current: false, countDelta: null });
  });

  it("is empty when the set was never updated", () => {
    expect(buildSetUpdatesResponse(3, [ev("b", "GRANTED", 2)] as any)).toEqual({ communityId: 3, items: [] });
  });
});
