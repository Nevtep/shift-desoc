import { describe, expect, it } from "vitest";

import { createDefaultDeploymentConfig, mintsNoVotingPower, validateDeploymentConfig } from "../../../../lib/deploy/config";

function validConfig() {
  return {
    ...createDefaultDeploymentConfig("0x1111111111111111111111111111111111111111"),
    communityName: "Shift",
    communityDescription: "Desc",
    treasuryStableToken: "0x2222222222222222222222222222222222222222",
    supportedTokensCsv: "0x2222222222222222222222222222222222222222",
    authorityMode: "governance_managed" as const,
    // SHI-231: governance-managed needs a positive founder amount and at least one founder.
    founderWalletsCsv: "0x3333333333333333333333333333333333333333",
    initialTokenAmount: "100"
  };
}

describe("deployment config authority mode", () => {
  it("has no pre-selected authority mode", () => {
    expect(createDefaultDeploymentConfig().authorityMode).toBe("");
  });

  it("requires an authority mode", () => {
    const result = validateDeploymentConfig({ ...validConfig(), authorityMode: "" });
    expect(result.isValid).toBe(false);
    expect(result.errors).toContain("Authority mode is required (Admin-managed or Governance-managed).");
  });

  it("rejects an unknown authority mode", () => {
    const result = validateDeploymentConfig({ ...validConfig(), authorityMode: "other" as never });
    expect(result.isValid).toBe(false);
  });

  it.each(["admin_managed", "governance_managed"] as const)("accepts %s", (mode) => {
    expect(validateDeploymentConfig({ ...validConfig(), authorityMode: mode }).isValid).toBe(true);
  });

  it("SHI-231: governance_managed is blocked without an amount or without founders", () => {
    const base = validConfig();
    expect(validateDeploymentConfig({ ...base, initialTokenAmount: "" }).isValid).toBe(false);
    expect(validateDeploymentConfig({ ...base, initialTokenAmount: "0" }).isValid).toBe(false);
    expect(validateDeploymentConfig({ ...base, founderWalletsCsv: "" }).isValid).toBe(false);
  });
});

describe("zero voting power warning (SHI-327 R-04)", () => {
  const admin = { ...validConfig(), authorityMode: "admin_managed" as const, founderWalletsCsv: "", initialTokenAmount: "" };

  it("warns an admin-managed community that would mint no tokens, without making it invalid", () => {
    expect(mintsNoVotingPower(admin)).toBe(true);
    expect(validateDeploymentConfig(admin).isValid).toBe(true);
  });

  it("does not warn when anyone receives tokens, nor in governance-managed mode (already an error there)", () => {
    expect(mintsNoVotingPower({ ...admin, initialTokenAmount: "10" })).toBe(false);
    expect(mintsNoVotingPower({ ...admin, initialMembersCsv: "0x3333333333333333333333333333333333333333:5" })).toBe(false);
    expect(mintsNoVotingPower({ ...admin, authorityMode: "governance_managed" })).toBe(false);
  });
});
