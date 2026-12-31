import { describe, expect, it } from "vitest";

import { buildRosterResponse } from "../../src/verifiers/roster";

const row = (verifier: string, power: bigint, isBanned = false, banReasonCid: string | null = null) => ({
  id: `3:${verifier}`,
  communityId: 3,
  verifier,
  power,
  isBanned,
  banReasonCid,
  lastEventName: "VerifierGranted",
  lastEventTxHash: "0xtx",
  lastEventBlock: 10n,
  updatedAt: new Date("2026-01-01T00:00:00Z"),
});

describe("buildRosterResponse", () => {
  it("returns an empty roster with zero summary", () => {
    expect(buildRosterResponse(3, [])).toEqual({
      communityId: 3,
      summary: { verifiers: 0, eligibleVerifiers: 0, bannedVerifiers: 0, totalPower: "0" },
      items: [],
    });
  });

  it("sorts by power, computes share in basis points and statuses; banned power does not count as eligible", () => {
    const res = buildRosterResponse(3, [
      row("0xb", 100n),
      row("0xa", 300n),
      row("0xc", 50n, true, "bafy"),
      row("0xd", 0n),
    ]);
    expect(res.summary).toEqual({ verifiers: 3, eligibleVerifiers: 2, bannedVerifiers: 1, totalPower: "400" });
    expect(res.items.map((i) => [i.verifier, i.status, i.shareBps])).toEqual([
      ["0xa", "ACTIVE", 7500],
      ["0xb", "ACTIVE", 2500],
      ["0xc", "BANNED", 0],
      ["0xd", "NOT_ELIGIBLE", 0],
    ]);
    expect(res.items[2]).toMatchObject({ power: "50", banReasonCid: "bafy" });
  });
});
