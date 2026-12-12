import { describe, expect, it } from "vitest";

import {
  allVerificationChecksPassed,
  evaluateVerificationSnapshot
} from "../../../../lib/deploy/verification";

describe("verification parity", () => {
  it("returns deterministic checks and all pass on valid snapshot", () => {
    const checks = evaluateVerificationSnapshot({
      communityId: 1,
      modules: { valuableActionRegistryMatches: true },
      vptInitialized: true,
      roles: {
        rrPositionManager: true,
        verifierManagerCallerEngagements: true,
        rrDistributor: true,
        commerceDisputesCaller: true,
        cohortRevenueRouter: true,
        housingMarketplaceCaller: true,
        cohortInvestmentRecorder: true,
        vaIssuerRequestHub: true,
        vaIssuerPositionManager: true,
        vaIssuerInvestmentCohortManager: true,
        vaIssuerCredentialManager: true,
        membershipMinterEngagements: true,
        vaSbtManagerRegistry: true
      },
      marketplaceActive: true,
      revenueTreasurySet: true
    });

    expect(checks).toHaveLength(17);
    expect(allVerificationChecksPassed(checks)).toBe(true);
  });

  it("includes explicit failure reasons for failing checks", () => {
    const checks = evaluateVerificationSnapshot({
      communityId: 1,
      modules: { valuableActionRegistryMatches: false },
      vptInitialized: false,
      roles: {
        rrPositionManager: false,
        verifierManagerCallerEngagements: false,
        rrDistributor: false,
        commerceDisputesCaller: false,
        cohortRevenueRouter: false,
        housingMarketplaceCaller: false,
        cohortInvestmentRecorder: false,
        vaIssuerRequestHub: false,
        vaIssuerPositionManager: false,
        vaIssuerInvestmentCohortManager: false,
        vaIssuerCredentialManager: false,
        membershipMinterEngagements: false,
        vaSbtManagerRegistry: false
      },
      marketplaceActive: false,
      revenueTreasurySet: false
    });

    expect(allVerificationChecksPassed(checks)).toBe(false);
    expect(checks.filter((c) => !c.passed).every((c) => Boolean(c.failureReason))).toBe(true);
  });

  describe("authority mode checks", () => {
    const base = {
      communityId: 1,
      modules: { valuableActionRegistryMatches: true },
      vptInitialized: true,
      roles: {
        rrPositionManager: true,
        verifierManagerCallerEngagements: true,
        rrDistributor: true,
        commerceDisputesCaller: true,
        cohortRevenueRouter: true,
        housingMarketplaceCaller: true,
        cohortInvestmentRecorder: true,
        vaIssuerRequestHub: true,
        vaIssuerPositionManager: true,
        vaIssuerInvestmentCohortManager: true,
        vaIssuerCredentialManager: true,
        membershipMinterEngagements: true,
        vaSbtManagerRegistry: true
      },
      marketplaceActive: true,
      revenueTreasurySet: true,
      membershipTokenSupply: 10n ** 18n
    };
    const pick = (checks: ReturnType<typeof evaluateVerificationSnapshot>) =>
      Object.fromEntries(checks.filter((c) => c.key.startsWith("AUTHORITY_")).map((c) => [c.key, c]));

    it("keeps the 17 legacy checks and adds none without a mode", () => {
      expect(evaluateVerificationSnapshot(base)).toHaveLength(17);
    });

    it("admin_managed passes when deployer holds ADMIN and timelock/coordinator do not", () => {
      const checks = evaluateVerificationSnapshot(
        { ...base, authority: { deployer: true, timelock: false, bootstrapCoordinator: false } },
        "admin_managed"
      );
      expect(checks).toHaveLength(20);
      const a = pick(checks);
      expect(a.AUTHORITY_DEPLOYER_ADMIN).toMatchObject({ passed: true, polarity: "positive" });
      expect(a.AUTHORITY_TIMELOCK_ADMIN).toMatchObject({ passed: true, polarity: "negative" });
      expect(a.AUTHORITY_BOOTSTRAP_ADMIN).toMatchObject({ passed: true, polarity: "negative" });
      expect(allVerificationChecksPassed(checks)).toBe(true);
    });

    const governorReady = {
      governorProposer: true,
      governorExecutor: true,
      governorCanceller: true,
      deployerTimelockAdmin: false
    };

    it("SHI-179: governance_managed fails closed when the Governor timelock roles were not read", () => {
      const checks = evaluateVerificationSnapshot(
        { ...base, authority: { deployer: false, timelock: true, bootstrapCoordinator: false } },
        "governance_managed"
      );
      expect(checks.filter((c) => c.key.startsWith("TIMELOCK_")).every((c) => !c.passed)).toBe(true);
      expect(allVerificationChecksPassed(checks)).toBe(false);
    });

    it("SHI-179: a missing Governor role or a lingering deployer timelock admin fails governance_managed", () => {
      for (const timelockRoles of [
        { ...governorReady, governorProposer: false },
        { ...governorReady, governorExecutor: false },
        { ...governorReady, governorCanceller: false },
        { ...governorReady, deployerTimelockAdmin: true }
      ]) {
        const checks = evaluateVerificationSnapshot(
          { ...base, authority: { deployer: false, timelock: true, bootstrapCoordinator: false, timelockRoles } },
          "governance_managed"
        );
        expect(allVerificationChecksPassed(checks)).toBe(false);
      }
    });

    it("SHI-179: admin_managed does not require timelock roles", () => {
      const checks = evaluateVerificationSnapshot(
        { ...base, authority: { deployer: true, timelock: false, bootstrapCoordinator: false } },
        "admin_managed"
      );
      expect(checks.some((c) => c.key.startsWith("TIMELOCK_"))).toBe(false);
    });

    it("governance_managed passes when timelock holds ADMIN and deployer/coordinator do not", () => {
      const checks = evaluateVerificationSnapshot(
        { ...base, authority: { deployer: false, timelock: true, bootstrapCoordinator: false, timelockRoles: governorReady } },
        "governance_managed"
      );
      const a = pick(checks);
      expect(a.AUTHORITY_TIMELOCK_ADMIN).toMatchObject({ passed: true, polarity: "positive" });
      expect(a.AUTHORITY_DEPLOYER_ADMIN).toMatchObject({ passed: true, polarity: "negative" });
      expect(allVerificationChecksPassed(checks)).toBe(true);
    });

    it("admin_managed outcome fails governance_managed verification and blocks completion", () => {
      const checks = evaluateVerificationSnapshot(
        { ...base, authority: { deployer: true, timelock: false, bootstrapCoordinator: false } },
        "governance_managed"
      );
      const a = pick(checks);
      expect(a.AUTHORITY_TIMELOCK_ADMIN.passed).toBe(false);
      expect(a.AUTHORITY_DEPLOYER_ADMIN.passed).toBe(false);
      expect(a.AUTHORITY_DEPLOYER_ADMIN.failureReason).toMatch(/deployer/i);
      expect(allVerificationChecksPassed(checks)).toBe(false);
    });

    it("SHI-231: governance_managed requires governance power to exist (MembershipToken totalSupply > 0)", () => {
      const authority = { deployer: false, timelock: true, bootstrapCoordinator: false, timelockRoles: governorReady };
      const pickPower = (supply: bigint | undefined) =>
        evaluateVerificationSnapshot({ ...base, authority, membershipTokenSupply: supply }, "governance_managed");

      const minted = pickPower(10n ** 20n);
      expect(minted.find((c) => c.key === "FOUNDER_VOTING_POWER")?.passed).toBe(true);
      expect(allVerificationChecksPassed(minted)).toBe(true);

      for (const supply of [0n, undefined]) {
        const checks = pickPower(supply);
        const check = checks.find((c) => c.key === "FOUNDER_VOTING_POWER");
        expect(check?.passed).toBe(false);
        expect(check?.failureReason).toMatch(/total supply|could not be read/i);
        expect(allVerificationChecksPassed(checks)).toBe(false);
      }
    });

    it("SHI-231: admin_managed does not require founder voting power", () => {
      const checks = evaluateVerificationSnapshot(
        { ...base, authority: { deployer: true, timelock: false, bootstrapCoordinator: false }, membershipTokenSupply: 0n },
        "admin_managed"
      );
      expect(checks.some((c) => c.key === "FOUNDER_VOTING_POWER")).toBe(false);
    });

    it("a lingering bootstrap coordinator ADMIN fails either mode", () => {
      for (const mode of ["admin_managed", "governance_managed"] as const) {
        const authority =
          mode === "admin_managed"
            ? { deployer: true, timelock: false, bootstrapCoordinator: true }
            : { deployer: false, timelock: true, bootstrapCoordinator: true, timelockRoles: governorReady };
        const checks = evaluateVerificationSnapshot({ ...base, authority }, mode);
        expect(pick(checks).AUTHORITY_BOOTSTRAP_ADMIN.passed).toBe(false);
        expect(allVerificationChecksPassed(checks)).toBe(false);
      }
    });

    it("passes the coordinator check when no coordinator is configured", () => {
      const checks = evaluateVerificationSnapshot(
        { ...base, authority: { deployer: true, timelock: false } },
        "admin_managed"
      );
      expect(pick(checks).AUTHORITY_BOOTSTRAP_ADMIN.passed).toBe(true);
    });

    it("fails closed when a mode is selected but ADMIN holders were not read", () => {
      const checks = evaluateVerificationSnapshot(base, "admin_managed");
      expect(checks).toHaveLength(20);
      expect(Object.values(pick(checks)).every((c) => !c.passed)).toBe(true);
      expect(allVerificationChecksPassed(checks)).toBe(false);
    });
  });
});

describe("SHI-236 member checks", () => {
  const base = {
    communityId: 1,
    modules: { valuableActionRegistryMatches: true },
    vptInitialized: true,
    roles: {
      rrPositionManager: true,
      verifierManagerCallerEngagements: true,
      rrDistributor: true,
      commerceDisputesCaller: true,
      cohortRevenueRouter: true,
      housingMarketplaceCaller: true,
      cohortInvestmentRecorder: true,
      vaIssuerRequestHub: true,
      vaIssuerPositionManager: true,
      vaIssuerInvestmentCohortManager: true,
      vaIssuerCredentialManager: true,
      membershipMinterEngagements: true,
      vaSbtManagerRegistry: true
    },
    marketplaceActive: true,
    revenueTreasurySet: true
  };

  it("passes when the member type is defined and the deployer is a member", () => {
    const checks = evaluateVerificationSnapshot({ ...base, membership: { typeDefined: true, deployerIsMember: true } });
    expect(checks.filter((c) => c.key.startsWith("MEMBER_"))).toHaveLength(2);
    expect(allVerificationChecksPassed(checks)).toBe(true);
  });

  it("fails with a clear reason when the type is missing or the deployer is not a member", () => {
    const checks = evaluateVerificationSnapshot({ ...base, membership: { typeDefined: false, deployerIsMember: false } });
    expect(allVerificationChecksPassed(checks)).toBe(false);
    expect(checks.find((c) => c.key === "MEMBER_CREDENTIAL_TYPE_DEFINED")?.failureReason).toMatch(/community-member/);
    expect(checks.find((c) => c.key === "MEMBER_DEPLOYER_IS_MEMBER")?.failureReason).toMatch(/not a community member/i);
  });
});

