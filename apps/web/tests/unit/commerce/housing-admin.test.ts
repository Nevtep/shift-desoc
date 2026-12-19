import { describe, expect, it } from "vitest";

import { buildHousingOfferArgs, validateCancellationBps } from "../../../lib/commerce/housing-admin";
import housing from "../../../abis/HousingManager.json" assert { type: "json" };

const A = "0x00000000000000000000000000000000000000a1" as const;
const O = "0x00000000000000000000000000000000000000b2" as const;

describe("housing admin helpers", () => {
  it("builds createOffer args for a HOUSING unit (7 args, no stablecoin)", () => {
    expect(buildHousingOfferArgs({ housing: A, unitId: 3n, operator: O, metadataURI: "ipfs://x" })).toEqual([1, A, 3n, 0n, 0n, O, "ipfs://x"]);
  });

  it("accepts cancellation policy bps within 0..10000", () => {
    expect(validateCancellationBps(0n)).toBe(true);
    expect(validateCancellationBps(10_000n)).toBe(true);
    expect(validateCancellationBps(10_001n)).toBe(false);
  });

  it("createUnit in the merged ABI has no owner argument (the unit belongs to the community treasury)", () => {
    const fn = (housing.abi as Array<{ type: string; name?: string; inputs?: Array<{ name: string }> }>).find((i) => i.type === "function" && i.name === "createUnit");
    expect(fn?.inputs?.map((i) => i.name)).toEqual(["metadataURI", "basePrice", "capacity", "cancellationPolicyBps"]);
  });
});
