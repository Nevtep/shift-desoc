import { describe, expect, it } from "vitest";

import { buildHousingOfferArgs, validateCancellationBps } from "../../../lib/commerce/housing-admin";

const A = "0x00000000000000000000000000000000000000a1" as const;
const S = "0x00000000000000000000000000000000000000b2" as const;

describe("housing admin helpers", () => {
  it("builds createOffer args for a HOUSING unit paid in stablecoin", () => {
    expect(buildHousingOfferArgs({ housing: A, unitId: 3n, stablecoin: S, metadataURI: "ipfs://x" })).toEqual([1, A, 3n, 0n, S, false, true, 0n, S, 0n, "ipfs://x"]);
  });

  it("accepts cancellation policy bps within 0..10000", () => {
    expect(validateCancellationBps(0n)).toBe(true);
    expect(validateCancellationBps(10_000n)).toBe(true);
    expect(validateCancellationBps(10_001n)).toBe(false);
  });
});
