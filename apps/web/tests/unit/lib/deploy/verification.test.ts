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
        vaIssuerPositionManager: true,
        vaIssuerInvestmentCohortManager: true,
        vaIssuerCredentialManager: true,
        membershipMinterEngagements: true,
        vaSbtManagerRegistry: true
      },
      marketplaceActive: true,
      revenueTreasurySet: true
    });

    expect(checks).toHaveLength(16);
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
        vaIssuerPositionManager: true,
        vaIssuerInvestmentCohortManager: true,
        vaIssuerCredentialManager: true,
        membershipMinterEngagements: true,
        vaSbtManagerRegistry: true
      },
      marketplaceActive: true,
      revenueTreasurySet: true,
      membershipTokenSupply: 10n ** 18n,
      adminApprover: { held: true, accessManager: "0x1000000000000000000000000000000000000003", account: "0xabc1230000000000000000000000000000000000" }
    };
    const pick = (checks: ReturnType<typeof evaluateVerificationSnapshot>) =>
      Object.fromEntries(checks.filter((c) => c.key.startsWith("AUTHORITY_")).map((c) => [c.key, c]));

    it("keeps the 16 legacy checks and adds none without a mode", () => {
      expect(evaluateVerificationSnapshot(base)).toHaveLength(16);
    });

    it("SHI-337: adds the work offers checks only for a community with the module, and the arbitrator only when configured", () => {
      const offers = (workOffers: object) =>
        evaluateVerificationSnapshot({ ...base, workOffers } as never)
          .filter((c) => c.key.startsWith("WORK_OFFERS_"))
          .map((c) => [c.key, c.passed]);
      expect(offers({ registered: true, treasuryCallAllowed: false })).toEqual([
        ["WORK_OFFERS_REGISTERED", true],
        ["WORK_OFFERS_TREASURY_CALL", false]
      ]);
      expect(offers({ registered: false, treasuryCallAllowed: true, arbitratorSet: false })).toEqual([
        ["WORK_OFFERS_REGISTERED", false],
        ["WORK_OFFERS_TREASURY_CALL", true],
        ["WORK_OFFERS_ARBITRATOR_SET", false]
      ]);
    });

    it("SHI-352: fails when the treasury cannot collect its sales revenue, and says so", () => {
      const collection = (treasuryCanCollect: boolean) =>
        evaluateVerificationSnapshot({ ...base, commerce: { treasuryCanCollect } } as never).find((c) => c.key === "REVENUE_ROUTER_TREASURY_COLLECTION");
      expect(collection(true)).toMatchObject({ passed: true });
      expect(collection(false)).toMatchObject({
        passed: false,
        failureReason: "TreasuryAdapter lets the treasury collect its sales revenue: not wired"
      });
    });

    it("SHI-348: adds the jury checks with their reasons, and says when only the known accounts were read", () => {
      const jury = (juryRandomness: object) =>
        evaluateVerificationSnapshot({ ...base, juryRandomness } as never).filter((c) => c.key.startsWith("JURY_"));
      const good = { provider: [], network: [], roles: [] };
      expect(jury(good).map((c) => [c.key, c.passed])).toEqual([
        ["JURY_PROVIDER_SET", true],
        ["JURY_VRF_NETWORK", true],
        ["JURY_ROLES", true]
      ]);
      const bad = jury({ ...good, network: ["it waits 3 confirmations"], historyGap: "the node refused" });
      expect(bad[1]).toMatchObject({ passed: false, failureReason: expect.stringContaining("it waits 3 confirmations") });
      expect(bad[2]).toMatchObject({ passed: true, warning: expect.stringMatching(/only the known accounts.*the node refused/i) });
      expect(jury(good)[2].warning).toBeUndefined();
    });

    it("SHI-337: fails, with the modules named, when a module serves another community", () => {
      const check = (communityBinding: object) =>
        evaluateVerificationSnapshot({ ...base, communityBinding } as never).find((c) => c.key === "MODULES_COMMUNITY_ID");
      expect(check({ ok: true })).toMatchObject({ passed: true });
      expect(check({ ok: false, reason: "WorkOffers belongs to community 9" })).toMatchObject({
        passed: false,
        failureReason: expect.stringMatching(/WorkOffers belongs to community 9/)
      });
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

    it("a lingering deployer MEMBERSHIP_TOKEN_MINTER_ROLE fails governance_managed; unread or absent is not checked", () => {
      const run = (deployerMinter?: boolean) =>
        evaluateVerificationSnapshot(
          { ...base, authority: { deployer: false, timelock: true, bootstrapCoordinator: false, timelockRoles: governorReady, ...(deployerMinter === undefined ? {} : { deployerMinter }) } },
          "governance_managed"
        );
      expect(run(true).find((c) => c.key === "AUTHORITY_DEPLOYER_MINTER")?.passed).toBe(false);
      expect(run(false).find((c) => c.key === "AUTHORITY_DEPLOYER_MINTER")?.passed).toBe(true);
      expect(run(undefined).some((c) => c.key === "AUTHORITY_DEPLOYER_MINTER")).toBe(false);
    });

    it("a lingering or pending deployer approver role (16) fails governance_managed; absent probe is not checked", () => {
      const run = (deployerApprover?: boolean) =>
        evaluateVerificationSnapshot(
          { ...base, authority: { deployer: false, timelock: true, bootstrapCoordinator: false, timelockRoles: governorReady, ...(deployerApprover === undefined ? {} : { deployerApprover }) } },
          "governance_managed"
        );
      expect(run(true).find((c) => c.key === "AUTHORITY_DEPLOYER_APPROVER")?.passed).toBe(false);
      expect(run(false).find((c) => c.key === "AUTHORITY_DEPLOYER_APPROVER")?.passed).toBe(true);
      expect(run(undefined).some((c) => c.key === "AUTHORITY_DEPLOYER_APPROVER")).toBe(false);
    });

    it("a pending (delayed, not yet active) deployer ADMIN grant fails governance_managed; absent probe is not checked", () => {
      const run = (deployerAdminGrant?: boolean) =>
        evaluateVerificationSnapshot(
          { ...base, authority: { deployer: false, timelock: true, bootstrapCoordinator: false, timelockRoles: governorReady, ...(deployerAdminGrant === undefined ? {} : { deployerAdminGrant }) } },
          "governance_managed"
        );
      expect(run(true).find((c) => c.key === "AUTHORITY_DEPLOYER_ADMIN")?.passed).toBe(false);
      expect(run(false).find((c) => c.key === "AUTHORITY_DEPLOYER_ADMIN")?.passed).toBe(true);
      expect(run(undefined).find((c) => c.key === "AUTHORITY_DEPLOYER_ADMIN")?.passed).toBe(true);
    });

    it("SHI-348: in both modes, the deployer may not propose, execute or cancel in the timelock", () => {
      for (const mode of ["admin_managed", "governance_managed"] as const) {
        const governance = mode === "governance_managed";
        const run = (deployerOtherRoles: string[]) =>
          evaluateVerificationSnapshot(
            { ...base, authority: { deployer: !governance, timelock: governance, bootstrapCoordinator: false, timelockRoles: { ...governorReady, deployerTimelockAdmin: !governance, deployerOtherRoles } } } as never,
            mode
          ).find((c) => c.key === "TIMELOCK_DEPLOYER_ROLES");
        expect(run([])?.passed, mode).toBe(true);
        expect(run(["PROPOSER_ROLE"]), mode).toMatchObject({ passed: false, failureReason: expect.stringContaining("PROPOSER_ROLE") });
      }
    });

    it("SHI-348: another wallet with the powers of the timelock fails after the handoff and before it, and warns while admin-managed", () => {
      const check = (problems: string[], mode: "admin_managed" | "governance_managed", beforeHandoff?: boolean, historyGap?: string) =>
        evaluateVerificationSnapshot({ ...base, otherAuthority: { problems, historyGap }, juryRandomness: { provider: [], network: [], roles: [], historyGap } } as never, mode, { beforeHandoff }).find(
          (c) => c.key === "AUTHORITY_OTHER_HOLDERS"
        )!;
      const found = ["0xabc holds ADMIN_ROLE. Revoke it with: cast send"];
      expect(check(found, "governance_managed")).toMatchObject({ passed: false, failureReason: expect.stringContaining("0xabc holds ADMIN_ROLE. Revoke it") });
      expect(check(found, "admin_managed", true)).toMatchObject({ passed: false });
      expect(check(found, "admin_managed")).toMatchObject({ passed: true, warning: expect.stringMatching(/handoff refuses.*0xabc holds ADMIN_ROLE/) });
      expect(check([], "governance_managed")).toMatchObject({ passed: true });
      expect(check([], "governance_managed").warning).toBeUndefined();
      // Without the whole history: a warning to see, and nothing irreversible goes on
      for (const mode of ["admin_managed", "governance_managed"] as const) {
        expect(check([], mode, false, "the node refused")).toMatchObject({ passed: true, warning: expect.stringMatching(/only the known accounts.*the node refused/i) });
      }
      expect(check([], "admin_managed", true, "the node refused")).toMatchObject({ passed: false, failureReason: expect.stringMatching(/the node refused.*try again or use another RPC/i) });
      // Never passes unread, in any mode
      expect(check(["ADMIN_ROLE of 0xabc could not be read, try again or use another RPC"], "admin_managed")).toMatchObject({ passed: false, failureReason: expect.stringMatching(/did not answer.*try again/) });
    });

    it("SHI-348: reads without an answer fail the result, apart from the wrong settings", () => {
      const run = (extra: object) => evaluateVerificationSnapshot({ ...base, ...extra } as never);
      expect(run({ unansweredReads: 0 }).some((c) => c.key === "CHAIN_READS")).toBe(false);
      expect(run({ unansweredReads: 3 })[0]).toMatchObject({ key: "CHAIN_READS", passed: false, failureReason: expect.stringMatching(/3 reads.*Try again/) });
      const reason = run({ accessWiring: ["x is closed", "y could not be read, try again or use another RPC"] }).find((c) => c.key === "ACCESS_SELECTOR_BINDINGS")?.failureReason;
      expect(reason).toMatch(/: x is closed\. The network node did not answer.*try again or use another RPC: y$/);
    });

    it("SHI-348: a problem in the access wiring fails one check that names it", () => {
      const check = (accessWiring: string[]) =>
        evaluateVerificationSnapshot({ ...base, accessWiring } as never).find((c) => c.key === "ACCESS_SELECTOR_BINDINGS");
      expect(check([])?.passed).toBe(true);
      const failed = check(["a", "b", "c", "d", "e", "f", "g"]);
      expect(failed?.passed).toBe(false);
      expect(failed?.failureReason).toContain("a; b; c; d; e (+2 more)");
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
        { ...base, authority: { deployer: false, timelock: true, bootstrapCoordinator: false, timelockRoles: governorReady }, registryAdmin: { timelockIsAdmin: true, deployerIsAdmin: false, adminCount: 1 } },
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
        evaluateVerificationSnapshot({ ...base, authority, membershipTokenSupply: supply, registryAdmin: { timelockIsAdmin: true, deployerIsAdmin: false, adminCount: 1 } }, "governance_managed");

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

describe("verification of the freeze wiring (Safe treasury, registry admin, Engagements issuer role)", () => {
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
      vaIssuerPositionManager: true,
      vaIssuerInvestmentCohortManager: true,
      vaIssuerCredentialManager: true,
      membershipMinterEngagements: true,
      vaSbtManagerRegistry: true,
    },
    marketplaceActive: true,
    revenueTreasurySet: true,
  };
  const find = (checks: ReturnType<typeof evaluateVerificationSnapshot>, key: string) => checks.find((c) => c.key === key);
  const goodTreasury = {
    safeConfig: { ok: true },
    guardInstalled: true,
    adapterGuardSet: true,
    consumersAreSafe: { registryVault: true, revenueRouter: true },
    guardBoundToTimelock: true,
    guardPinsHelper: true,
    missingGuardians: [] as string[],
  };

  it("adds nothing when the snapshot carries none of the new facts (legacy run)", () => {
    expect(evaluateVerificationSnapshot(base)).toHaveLength(16);
  });

  it("fails the Safe checks with the reason the on-chain read gave", () => {
    const checks = evaluateVerificationSnapshot({
      ...base,
      treasury: { ...goodTreasury, safeConfig: { ok: false, reason: "Safe owners mismatch: 0xabc" }, guardInstalled: false, adapterGuardSet: false },
    });
    expect(find(checks, "TREASURY_SAFE_CONFIG")).toMatchObject({ passed: false, failureReason: expect.stringContaining("Safe owners mismatch") });
    expect(find(checks, "TREASURY_GUARD_INSTALLED")?.passed).toBe(false);
    expect(find(checks, "TREASURY_ADAPTER_GUARD")?.passed).toBe(false);
    expect(allVerificationChecksPassed(checks)).toBe(false);
  });

  it("passes the Safe checks when owners, guards and the adapter agree", () => {
    const checks = evaluateVerificationSnapshot({ ...base, treasury: goodTreasury });
    for (const key of ["TREASURY_SAFE_CONFIG", "TREASURY_GUARD_INSTALLED", "TREASURY_ADAPTER_GUARD"]) expect(find(checks, key)?.passed).toBe(true);
  });

  it("requires Engagements to hold the registry issuer role when the snapshot reports it", () => {
    const missing = evaluateVerificationSnapshot({ ...base, roles: { ...base.roles, vaIssuerEngagements: false } });
    expect(find(missing, "ROLE_VA_ISSUER_ENGAGEMENTS")).toMatchObject({ passed: false });
    const ok = evaluateVerificationSnapshot({ ...base, roles: { ...base.roles, vaIssuerEngagements: true } });
    expect(find(ok, "ROLE_VA_ISSUER_ENGAGEMENTS")?.passed).toBe(true);
  });

  it("governance-managed: the registry admin set must be exactly the timelock", () => {
    const authority = { deployer: false, timelock: true, bootstrapCoordinator: false, timelockRoles: { governorProposer: true, governorExecutor: true, governorCanceller: true, deployerTimelockAdmin: false } };
    const good = evaluateVerificationSnapshot({ ...base, authority, membershipTokenSupply: 1n, registryAdmin: { timelockIsAdmin: true, deployerIsAdmin: false, adminCount: 1 } }, "governance_managed");
    expect(find(good, "REGISTRY_ADMIN_TIMELOCK")?.passed).toBe(true);
    const bad = evaluateVerificationSnapshot({ ...base, authority, membershipTokenSupply: 1n, registryAdmin: { timelockIsAdmin: true, deployerIsAdmin: true, adminCount: 2 } }, "governance_managed");
    expect(find(bad, "REGISTRY_ADMIN_TIMELOCK")).toMatchObject({ passed: false });
  });

  it("admin-managed: the registry admin check is not applied", () => {
    const checks = evaluateVerificationSnapshot({ ...base, registryAdmin: { timelockIsAdmin: false, deployerIsAdmin: true, adminCount: 1 } }, "admin_managed");
    expect(find(checks, "REGISTRY_ADMIN_TIMELOCK")).toBeUndefined();
  });

  describe("fail closed (a check that could not run is a failing check)", () => {
    it("a Safe-flow run whose snapshot has no treasury facts fails every treasury check", () => {
      const checks = evaluateVerificationSnapshot({ ...base, treasuryExpected: true });
      for (const key of [
        "TREASURY_SAFE_CONFIG",
        "TREASURY_GUARD_INSTALLED",
        "TREASURY_ADAPTER_GUARD",
        "TREASURY_CONSUMERS_SAFE",
        "TREASURY_GUARD_TIMELOCK",
        "TREASURY_GUARD_HELPER_PINNED",
        "TREASURY_GUARDIANS",
      ]) {
        expect(find(checks, key), key).toMatchObject({ passed: false });
      }
      expect(allVerificationChecksPassed(checks)).toBe(false);
    });

    it("an EOA-treasury run (treasuryExpected false) is not asked for Safe facts", () => {
      const checks = evaluateVerificationSnapshot({ ...base, treasuryExpected: false });
      expect(find(checks, "TREASURY_SAFE_CONFIG")).toBeUndefined();
    });

    it("governance-managed fails when the registry admin set could not be read", () => {
      const authority = { deployer: false, timelock: true, bootstrapCoordinator: false, timelockRoles: { governorProposer: true, governorExecutor: true, governorCanceller: true, deployerTimelockAdmin: false } };
      const checks = evaluateVerificationSnapshot({ ...base, authority, membershipTokenSupply: 1n }, "governance_managed");
      expect(find(checks, "REGISTRY_ADMIN_TIMELOCK")).toMatchObject({ passed: false, failureReason: expect.stringContaining("could not be read") });
    });

    it("fails the Engagements issuer check when the role read errored", () => {
      const checks = evaluateVerificationSnapshot({ ...base, unreadable: ["vaIssuerEngagements"] });
      expect(find(checks, "ROLE_VA_ISSUER_ENGAGEMENTS")).toMatchObject({ passed: false, failureReason: expect.stringContaining("could not be read") });
    });
  });

  describe("parity with the Hardhat VERIFY", () => {
    it("passes when every consumer is the Safe, the guard is bound and pinned, and the guardians hold the role", () => {
      const checks = evaluateVerificationSnapshot({ ...base, treasuryExpected: true, treasury: goodTreasury });
      for (const key of ["TREASURY_CONSUMERS_SAFE", "TREASURY_GUARD_TIMELOCK", "TREASURY_GUARD_HELPER_PINNED", "TREASURY_GUARDIANS"]) {
        expect(find(checks, key)?.passed, key).toBe(true);
      }
    });

    it("names the consumer that does not point at the Safe", () => {
      const checks = evaluateVerificationSnapshot({
        ...base,
        treasuryExpected: true,
        treasury: { ...goodTreasury, consumersAreSafe: { registryVault: true, revenueRouter: false } },
      });
      expect(find(checks, "TREASURY_CONSUMERS_SAFE")).toMatchObject({
        passed: false,
        failureReason: expect.stringMatching(/RevenueRouter/),
      });
    });

    it("fails when the guard is not bound to the timelock or pins another helper", () => {
      const checks = evaluateVerificationSnapshot({
        ...base,
        treasuryExpected: true,
        treasury: { ...goodTreasury, guardBoundToTimelock: false, guardPinsHelper: false },
      });
      expect(find(checks, "TREASURY_GUARD_TIMELOCK")?.passed).toBe(false);
      expect(find(checks, "TREASURY_GUARD_HELPER_PINNED")?.passed).toBe(false);
    });

    it("lists the guardians that lack TREASURY_GUARDIAN_ROLE", () => {
      const checks = evaluateVerificationSnapshot({
        ...base,
        treasuryExpected: true,
        treasury: { ...goodTreasury, missingGuardians: ["0xabc"] },
      });
      expect(find(checks, "TREASURY_GUARDIANS")).toMatchObject({ passed: false, failureReason: expect.stringContaining("0xabc") });
    });

    it("fails a guarded treasury that has no guardian at all", () => {
      const checks = evaluateVerificationSnapshot({
        ...base,
        treasuryExpected: true,
        treasury: { ...goodTreasury, missingGuardians: [], noGuardians: true },
      });
      expect(find(checks, "TREASURY_GUARDIANS")).toMatchObject({ passed: false, failureReason: expect.stringContaining("No treasury guardian") });
    });
  });
});

describe("commerce wiring checks", () => {
  const snapshot = {
    communityId: 1,
    modules: { valuableActionRegistryMatches: true },
    vptInitialized: true,
    roles: {} as never,
    marketplaceActive: true,
    revenueTreasurySet: true
  };
  const keys = ["MARKETPLACE_PAYMENT_TOKEN_SET", "REVENUE_ROUTER_PAYMENT_TOKEN_SUPPORTED", "REVENUE_ROUTER_TREASURY_COLLECTION", "COMMERCE_DISPUTE_RECEIVER_SET"];
  const commerceOf = (checks: ReturnType<typeof evaluateVerificationSnapshot>) =>
    checks.filter((c) => [...keys, "COMMERCE_ARBITRATOR_SET"].includes(c.key));

  it("fails each unwired fact with a reason", () => {
    const checks = commerceOf(
      evaluateVerificationSnapshot({
        ...snapshot,
        commerce: { paymentTokenSet: false, paymentTokenRoutable: false, treasuryCanCollect: false, disputeReceiverSet: false }
      })
    );
    expect(checks.map((c) => c.key)).toEqual(keys);
    expect(checks.every((c) => !c.passed && Boolean(c.failureReason))).toBe(true);
  });

  it("checks the arbitrator only when one was configured", () => {
    const commerce = { paymentTokenSet: true, paymentTokenRoutable: true, treasuryCanCollect: true, disputeReceiverSet: true };
    expect(commerceOf(evaluateVerificationSnapshot({ ...snapshot, commerce })).map((c) => c.key)).toEqual(keys);
    expect(
      commerceOf(evaluateVerificationSnapshot({ ...snapshot, commerce: { ...commerce, arbitratorSet: false } })).at(-1)
    ).toMatchObject({ key: "COMMERCE_ARBITRATOR_SET", passed: false });
  });
});

describe("admin-managed approver role check (SHI-327)", () => {
  const snapshot = {
    communityId: 1,
    modules: { valuableActionRegistryMatches: true },
    vptInitialized: true,
    roles: {} as never,
    marketplaceActive: true,
    revenueTreasurySet: true,
    adminApprover: {
      held: false,
      accessManager: "0x1000000000000000000000000000000000000003",
      account: "0xabc1230000000000000000000000000000000000"
    }
  };
  const approver = (mode: "admin_managed" | "governance_managed") =>
    evaluateVerificationSnapshot(snapshot, mode).find((c) => c.key === "ADMIN_APPROVER_ROLE");

  it("fails in admin-managed with the exact grantRole command", () => {
    expect(approver("admin_managed")).toMatchObject({ passed: false });
    expect(approver("admin_managed")?.failureReason).toContain(
      `cast send ${snapshot.adminApprover.accessManager} "grantRole(uint64,address,uint32)" 16 ${snapshot.adminApprover.account} 0`
    );
  });

  it("is not checked in governance-managed mode", () => {
    expect(approver("governance_managed")).toBeUndefined();
  });
});

describe("admin approver fact absent (SHI-327)", () => {
  it("fails the required check instead of skipping it", () => {
    const check = evaluateVerificationSnapshot(
      { communityId: 1, modules: { valuableActionRegistryMatches: true }, vptInitialized: true, roles: {} as never, marketplaceActive: true, revenueTreasurySet: true },
      "admin_managed"
    ).find((c) => c.key === "ADMIN_APPROVER_ROLE");
    expect(check).toMatchObject({ passed: false, failureReason: "Role 16 of the admin wallet was not read from the chain" });
  });
});
