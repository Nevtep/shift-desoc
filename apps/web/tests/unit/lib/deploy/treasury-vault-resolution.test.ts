import { describe, expect, it } from "vitest";

import { resolveTreasuryVault } from "../../../../lib/deploy/factory-step-executor";

const SAFE = "0x5555555555555555555555555555555555555555" as const;
const EOA = "0x1111111111111111111111111111111111111111";

describe("resolveTreasuryVault (SHI-245/SHI-303)", () => {
  it("uses the Safe created for this run, even when an EOA vault is configured", () => {
    expect(resolveTreasuryVault({ treasurySafe: SAFE }, { config: { treasuryVault: EOA, allowEoaTreasury: false } as never })).toBe(SAFE);
  });

  it("refuses to continue without a Safe unless the EOA treasury is explicitly allowed", () => {
    expect(() => resolveTreasuryVault({}, { config: { treasuryVault: EOA, allowEoaTreasury: false } as never })).toThrow(
      /treasury Safe has not been created/,
    );
    expect(() => resolveTreasuryVault(undefined, { config: { treasuryVault: EOA } as never })).toThrow(/PROVISION_TREASURY_SAFE/);
  });

  it("honours the EOA vault only behind the explicit flag", () => {
    expect(resolveTreasuryVault({}, { config: { treasuryVault: EOA, allowEoaTreasury: true } as never })).toBe(EOA);
  });
});
