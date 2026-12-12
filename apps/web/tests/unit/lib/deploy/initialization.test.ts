import { describe, expect, it } from "vitest";

import { createDefaultDeploymentConfig, validateDeploymentConfig } from "../../../../lib/deploy/config";
import {
  STARTER_VALUABLE_ACTION,
  buildInitializationPlan,
  hasInitialization,
} from "../../../../lib/deploy/initialization";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const C = "0x3333333333333333333333333333333333333333";

function config(overrides: Partial<ReturnType<typeof createDefaultDeploymentConfig>> = {}) {
  return {
    ...createDefaultDeploymentConfig(A as `0x${string}`),
    communityName: "Shift",
    communityDescription: "Desc",
    treasuryStableToken: B,
    supportedTokensCsv: B,
    authorityMode: "governance_managed" as const,
    ...overrides,
  };
}

describe("initialization plan", () => {
  it("is empty by default so the community stays valid without the form", () => {
    const plan = buildInitializationPlan(createDefaultDeploymentConfig());
    expect(plan.members).toEqual([]);
    expect(plan.verifiers).toEqual([]);
    expect(plan.actions).toEqual([]);
    expect(hasInitialization(createDefaultDeploymentConfig())).toBe(false);
  });

  it("parses members as address[:amount] in whole tokens, defaulting to 1", () => {
    const plan = buildInitializationPlan(config({ initialMembersCsv: `${A}:100, ${B}` }));
    expect(plan.members).toEqual([A, B]);
    expect(plan.memberAmounts).toEqual([100n * 10n ** 18n, 10n ** 18n]);
  });

  it("gives each verifier weight 1 and appends the starter action when enabled", () => {
    const plan = buildInitializationPlan(config({ initialVerifiersCsv: `${A},${B},${C}`, includeStarterAction: true }));
    expect(plan.verifiers).toEqual([A, B, C]);
    expect(plan.verifierWeights).toEqual([1n, 1n, 1n]);
    expect(plan.actions).toEqual([STARTER_VALUABLE_ACTION]);
    expect(hasInitialization(config({ includeStarterAction: true }))).toBe(true);
  });

  it("starter action satisfies the registry validation rules", () => {
    expect(STARTER_VALUABLE_ACTION.membershipTokenReward).toBeGreaterThan(0);
    expect(STARTER_VALUABLE_ACTION.jurorsMin).toBeGreaterThan(0);
    expect(STARTER_VALUABLE_ACTION.jurorsMin).toBeLessThanOrEqual(STARTER_VALUABLE_ACTION.panelSize);
    expect(STARTER_VALUABLE_ACTION.verifyWindow).toBeGreaterThan(0);
    expect(STARTER_VALUABLE_ACTION.cooldownPeriod).toBeGreaterThan(0);
    expect(STARTER_VALUABLE_ACTION.evidenceSpecCID.length).toBeGreaterThan(0);
  });

  it("validation rejects malformed members, amounts and duplicates", () => {
    expect(validateDeploymentConfig(config({ initialMembersCsv: "nope" })).errors).toContain(
      "Initial members must be 0x addresses, optionally followed by :amount (whole tokens)."
    );
    expect(validateDeploymentConfig(config({ initialMembersCsv: `${A}:0` })).isValid).toBe(false);
    expect(validateDeploymentConfig(config({ initialMembersCsv: `${A},${A}` })).errors).toContain(
      "Initial members and verifiers must not repeat an address."
    );
    expect(validateDeploymentConfig(config({ initialVerifiersCsv: "0xabc" })).errors).toContain(
      "Initial verifiers must be comma-separated 0x addresses."
    );
    expect(validateDeploymentConfig(config({ initialMembersCsv: `${A}:5`, initialVerifiersCsv: `${B},${C}` })).isValid).toBe(true);
  });
});
