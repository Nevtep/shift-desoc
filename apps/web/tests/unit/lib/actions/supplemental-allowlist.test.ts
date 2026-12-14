import { describe, expect, it } from "vitest";

import { getAllowlistedSignatures } from "../../../../lib/actions/allowlist";
import { requiredTreasuryAllowlistSignatures } from "../../../../lib/actions/templates/treasury-targets";

describe("supplemental allowlist targets", () => {
  it("covers the Safe and guard signatures the treasury templates need", () => {
    const required = requiredTreasuryAllowlistSignatures();
    expect(getAllowlistedSignatures("treasuryVault")).toEqual(required.treasuryVault);
    for (const sig of required.treasuryPolicyGuard) {
      expect(getAllowlistedSignatures("treasuryPolicyGuard")).toContain(sig);
    }
  });

  it("exposes role and token admin calls as sorted proposal signatures", () => {
    for (const id of ["accessManager", "communityToken"] as const) {
      const sigs = getAllowlistedSignatures(id);
      expect(sigs.length).toBeGreaterThan(0);
      expect([...sigs].sort()).toEqual(sigs);
    }
  });

  it("merges supplements into a generated target instead of returning early (ParamController keeps generated entries and gains setUint256)", () => {
    const sigs = getAllowlistedSignatures("paramController");
    expect(sigs).toContain("setUint256(uint256,bytes32,uint256)");
    expect(sigs).toContain("setGovernanceParams(uint256,uint256,uint256,uint256)");
    expect([...sigs].sort()).toEqual(sigs);
    expect(new Set(sigs).size).toBe(sigs.length);
  });

  it("allowlists the restricted CommunityToken.mintTo(address,uint256)", () => {
    expect(getAllowlistedSignatures("communityToken")).toContain("mintTo(address,uint256)");
  });
});
