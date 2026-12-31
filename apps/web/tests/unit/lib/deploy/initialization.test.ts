import { describe, expect, it } from "vitest";

import { createDefaultDeploymentConfig, validateDeploymentConfig } from "../../../../lib/deploy/config";
import {
  STARTER_VALUABLE_ACTION,
  buildInitializationPlan,
  parseInitialTokenAmount,
  hasInitialization,
  treasuryGuardianAddresses,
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
    expect(validateDeploymentConfig(config({ initialVerifiersCsv: `${A},${A}` })).errors).toContain(
      "Initial members and verifiers must not repeat an address."
    );
    expect(validateDeploymentConfig(config({ initialVerifiersCsv: "0xabc" })).errors).toContain(
      "Initial verifiers must be comma-separated 0x addresses."
    );
    expect(validateDeploymentConfig(config({ founderWalletsCsv: A, initialTokenAmount: "1", initialMembersCsv: `${A}:5`, initialVerifiersCsv: `${B},${C}` })).isValid).toBe(true);
  });
});

describe("SHI-231 founders and initial token amount", () => {
  const D = "0x9999999999999999999999999999999999999999";
  const TOKEN = 10n ** 18n;

  it("includes the deployer first, then founders, all with the same amount", () => {
    const plan = buildInitializationPlan(config({ founderWalletsCsv: `${B}, ${C}`, initialTokenAmount: "100" }), D as `0x${string}`);
    expect(plan.members).toEqual([D, B, C]);
    expect(plan.memberAmounts).toEqual([100n * TOKEN, 100n * TOKEN, 100n * TOKEN]);
  });

  it("deduplicates founders case-insensitively and collapses a founder equal to the deployer", () => {
    const upper = `0x${B.slice(2).toUpperCase()}`;
    const plan = buildInitializationPlan(
      config({ founderWalletsCsv: `${B},${upper},${D}`, initialTokenAmount: "5" }),
      D as `0x${string}`,
    );
    expect(plan.members).toEqual([D, B]);
  });

  it("lets founders win over the same address in the optional extra members", () => {
    const plan = buildInitializationPlan(
      config({ founderWalletsCsv: B, initialTokenAmount: "7", initialMembersCsv: `${B}:99,${C}:3` }),
      D as `0x${string}`,
    );
    expect(plan.members).toEqual([D, B, C]);
    expect(plan.memberAmounts).toEqual([7n * TOKEN, 7n * TOKEN, 3n * TOKEN]);
  });

  it("plans the initialization transaction whenever the amount is positive", () => {
    expect(hasInitialization(config({ initialTokenAmount: "1" }))).toBe(true);
    expect(hasInitialization(config({ initialTokenAmount: "0" }))).toBe(false);
  });

  it("governance-managed requires a positive whole amount and at least one founder", () => {
    const errors = (o: object) => validateDeploymentConfig(config(o)).errors;
    expect(errors({ founderWalletsCsv: B })).toContain("Initial token amount must be a whole number greater than zero.");
    expect(errors({ founderWalletsCsv: B, initialTokenAmount: "0" })).toContain(
      "Initial token amount must be a whole number greater than zero.",
    );
    expect(errors({ founderWalletsCsv: B, initialTokenAmount: "1.5" })).toContain(
      "Initial token amount must be a whole number greater than zero.",
    );
    expect(errors({ initialTokenAmount: "10" })).toContain("At least one founder wallet is required.");
    expect(validateDeploymentConfig(config({ founderWalletsCsv: B, initialTokenAmount: "10" })).isValid).toBe(true);
  });

  it("rejects malformed founder addresses and founders without an amount, in any mode", () => {
    const admin = { authorityMode: "admin_managed" as const };
    expect(validateDeploymentConfig(config({ ...admin, founderWalletsCsv: "0xabc", initialTokenAmount: "1" })).errors).toContain(
      "Founder wallets must be comma-separated 0x addresses.",
    );
    expect(validateDeploymentConfig(config({ ...admin, founderWalletsCsv: B })).errors).toContain(
      "Initial token amount must be a whole number greater than zero.",
    );
    expect(validateDeploymentConfig(config(admin)).isValid).toBe(true);
  });

  it("caps founders, members and verifiers so the setup transaction stays under the per-transaction gas cap", () => {
    const wallets = (count: number, from: number) =>
      Array.from({ length: count }, (_, i) => `0x${(from + i).toString(16).padStart(40, "0")}`).join(",");
    const errors = (founders: number, members: number, verifiers: number) =>
      validateDeploymentConfig(
        config({ founderWalletsCsv: wallets(founders, 1), initialTokenAmount: "1", initialMembersCsv: wallets(members, 1000), initialVerifiersCsv: wallets(verifiers, 2000) }),
      ).errors;
    const tooMany = "The founders, initial members and verifiers do not fit in one transaction. Use fewer now and invite the rest after the deploy.";
    expect(errors(13, 0, 0)).toEqual([]);
    expect(errors(14, 0, 0)).toEqual(["At most 13 founder wallets are allowed."]);
    expect(errors(4, 25, 5)).toEqual([]);
    expect(errors(1, 59, 0)).toEqual([]);
    expect(errors(1, 60, 0)).toEqual([tooMany]);
    expect(errors(13, 0, 2)).toEqual([tooMany]);
  });

  it("rejects the zero address as a founder and amounts too large to mint", () => {
    const zero = "0x0000000000000000000000000000000000000000";
    expect(validateDeploymentConfig(config({ founderWalletsCsv: zero, initialTokenAmount: "1" })).errors).toContain(
      "Founder wallets must be comma-separated 0x addresses.",
    );
    expect(parseInitialTokenAmount("1".repeat(30))).toBeNull();
    expect(parseInitialTokenAmount("1000000")).toBe(1_000_000n * 10n ** 18n);
    // MembershipToken MAX_SUPPLY is 100M tokens: the whole batch (deployer + founders) must fit.
    expect(validateDeploymentConfig(config({ founderWalletsCsv: `${B},${C}`, initialTokenAmount: "40000000" })).errors).toContain(
      "Founders plus the deployer would exceed the 100,000,000 token supply cap.",
    );
  });
});

describe("SHI-246 treasury guardians", () => {
  it("admin-managed: guardians are the deployer plus the founder wallets (SHI-246)", () => {
    const admin = { authorityMode: "admin_managed" as const };
    expect(treasuryGuardianAddresses(config({ ...admin, founderWalletsCsv: `${B},${C},${A},${B}` }), A as `0x${string}`)).toEqual([A, B, C]);
    expect(treasuryGuardianAddresses(config({ ...admin, founderWalletsCsv: "" }), A as `0x${string}`)).toEqual([A]);
  });

  it("governance-managed: every listed founder, the deployer included when listed", () => {
    expect(treasuryGuardianAddresses(config({ founderWalletsCsv: `${B},${C},${A},${B}` }), A as `0x${string}`)).toEqual([B, C, A]);
    expect(treasuryGuardianAddresses(config({ founderWalletsCsv: A }), A as `0x${string}`)).toEqual([A]);
  });

  it("governance-managed: a deployer that is not listed is not a guardian", () => {
    expect(treasuryGuardianAddresses(config({ founderWalletsCsv: `${B},${C}` }), A as `0x${string}`)).toEqual([B, C]);
    expect(treasuryGuardianAddresses(config({ founderWalletsCsv: "" }), A as `0x${string}`)).toEqual([]);
  });
});
