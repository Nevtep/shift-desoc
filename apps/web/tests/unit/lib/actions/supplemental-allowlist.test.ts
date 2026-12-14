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
});
