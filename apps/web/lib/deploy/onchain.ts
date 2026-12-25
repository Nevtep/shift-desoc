import { keccak256, type Abi, type PublicClient } from "viem";

import { getContractAddress } from "../contracts";
import accessManagerArtifact from "../../abis/ShiftAccessManager.json" assert { type: "json" };
import communityRegistryArtifact from "../../abis/CommunityRegistry.json" assert { type: "json" };
import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };
import revenueRouterArtifact from "../../abis/RevenueRouter.json" assert { type: "json" };
import credentialManagerArtifact from "../../abis/CredentialManager.json" assert { type: "json" };
import verifierPowerTokenArtifact from "../../abis/VerifierPowerToken1155.json" assert { type: "json" };
import { ACCESS_MANAGED_AUTHORITY_ABI, COHORT_REGISTRY_ABI, COMMERCE_DISPUTES_ABI, ENGAGEMENTS_ABI, INVESTMENT_COHORT_MANAGER_ABI, COMMUNITY_REGISTRY_ABI, STORE_CATALOG_ABI, MEMBERSHIP_TOKEN_ABI, SHIFT_TIMELOCK_ABI, TREASURY_ADAPTER_ABI, TREASURY_POLICY_GUARD_ABI, WORK_OFFERS_ABI } from "./compiled-abis";
import { MEMBERSHIP_INVITES_KEY, WORK_OFFERS_KEY, readExtensionModule } from "../community-extension-modules";
import { WITHDRAW_TREASURY_SELECTOR, WORK_OFFERS_PUBLISH_SELECTOR } from "./treasury-calls";
import { describeBindingProblems, readCommunityBindings, withRegistryModules } from "./community-binding";
import { readAccessWiringProblems } from "./access-wiring";
import { readOtherAuthorityHolders } from "./authority-holders";
import { engagementsPredatesJuryRandomness, readJuryRandomnessProblems } from "./jury-randomness";
import { assertSafeConfig, loadSafeConstants } from "./safe-treasury";
import { readRoleGrants, type RoleGrants } from "./role-history";
import { steadyClient, unansweredReads } from "./steady-client";
import type { AuthorityAdminHolders, DeploymentRunAddresses, TimelockRoleHolders, VerificationSnapshot } from "./types";

const communityRegistryAbi = communityRegistryArtifact.abi as Abi;
const accessManagerAbi = accessManagerArtifact.abi as Abi;
const credentialManagerAbi = credentialManagerArtifact.abi as Abi;
const verifierPowerTokenAbi = verifierPowerTokenArtifact.abi as Abi;
const marketplaceAbi = marketplaceArtifact.abi as Abi;
const revenueRouterAbi = revenueRouterArtifact.abi as Abi;

/** The address when it is a non-zero 0x address, else undefined. */
function nonZero(value: string | undefined): `0x${string}` | undefined {
  return value && /^0x[a-fA-F0-9]{40}$/.test(value) && !/^0x0{40}$/.test(value) ? (value as `0x${string}`) : undefined;
}

const ROLES = {
  COHORT_REVENUE_ROUTER_ROLE: 1n,
  COHORT_INVESTMENT_RECORDER_ROLE: 2n,
  VALUABLE_ACTION_REGISTRY_ISSUER_ROLE: 3n,
  VALUABLE_ACTION_SBT_MANAGER_ROLE: 4n,
  MEMBERSHIP_TOKEN_MINTER_ROLE: 11n,
  REVENUE_ROUTER_DISTRIBUTOR_ROLE: 6n,
  REVENUE_ROUTER_POSITION_MANAGER_ROLE: 7n,
  COMMERCE_DISPUTES_HOLDER_ROLE: 13n,
  COMMERCE_DISPUTES_RESOLVER_ROLE: 20n,
  STORE_CHECKOUT_CALLER_ROLE: 19n,
  REVENUE_ROUTER_SANCTIONS_ROLE: 21n,
  INVESTOR_APPROVAL_OBJECTION_ROLE: 22n,
  HOUSING_MARKETPLACE_CALLER_ROLE: 14n,
  VERIFIER_MANAGER_CALLER_ROLE: 15n,
  TREASURY_GUARDIAN_ROLE: 18n,
  CREDENTIAL_MANAGER_APPROVER_ROLE: 16n
};

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** OpenZeppelin AccessManager ADMIN_ROLE id. */
const ADMIN_ROLE_ID = 0n;

export type AuthorityProbeTargets = {
  deployer: `0x${string}`;
  timelock: `0x${string}`;
  bootstrapCoordinator?: `0x${string}`;
  /** Also read whether the deployer still holds MEMBERSHIP_TOKEN_MINTER_ROLE; a failed read propagates (never skipped). */
  checkMinter?: boolean;
  /** Same for CREDENTIAL_MANAGER_APPROVER_ROLE (16). Both use getAccess: a pending (delayed) grant counts as held. */
  checkApprover?: boolean;
  /** Also read whether the deployer has any (pending included) ADMIN grant via getAccess; failures propagate. */
  checkAdminGrant?: boolean;
  /** Community Governor: probed for the TimelockController PROPOSER/EXECUTOR/CANCELLER roles (SHI-179). */
  governor?: `0x${string}`;
  /** The original admin when it is not `deployer`: the handoff has its own steps for its ADMIN and timelock admin roles. */
  formerAdmin?: `0x${string}`;
};

/** Canonical ADMIN_ROLE holder probe shared by wizard verification (mirrors verify-handoff-admin-role.ts). */
async function readTimelockRoleHolders(
  publicClient: PublicClient,
  timelock: `0x${string}`,
  governor: `0x${string}`,
  deployer: `0x${string}`
): Promise<TimelockRoleHolders> {
  const roleId = async (name: "PROPOSER_ROLE" | "EXECUTOR_ROLE" | "CANCELLER_ROLE" | "DEFAULT_ADMIN_ROLE") =>
    (await publicClient.readContract({ address: timelock, abi: SHIFT_TIMELOCK_ABI, functionName: name })) as `0x${string}`;
  const holds = async (role: `0x${string}`, account: `0x${string}`) =>
    Boolean(
      await publicClient.readContract({
        address: timelock,
        abi: SHIFT_TIMELOCK_ABI,
        functionName: "hasRole",
        args: [role, account]
      })
    );
  const [proposer, executor, canceller, admin] = await Promise.all([
    roleId("PROPOSER_ROLE"),
    roleId("EXECUTOR_ROLE"),
    roleId("CANCELLER_ROLE"),
    roleId("DEFAULT_ADMIN_ROLE")
  ]);
  const [governorProposer, governorExecutor, governorCanceller, deployerTimelockAdmin, ...deployerOthers] = await Promise.all([
    holds(proposer, governor),
    holds(executor, governor),
    holds(canceller, governor),
    holds(admin, deployer),
    holds(proposer, deployer),
    holds(executor, deployer),
    holds(canceller, deployer)
  ]);
  const deployerOtherRoles = ["PROPOSER_ROLE", "EXECUTOR_ROLE", "CANCELLER_ROLE"].filter((_, index) => deployerOthers[index]);
  return { governorProposer, governorExecutor, governorCanceller, deployerTimelockAdmin, deployerOtherRoles };
}

export async function readAuthorityAdminHolders(
  publicClient: PublicClient,
  accessManager: `0x${string}`,
  targets: AuthorityProbeTargets
): Promise<AuthorityAdminHolders> {
  const hasRoleId = async (roleId: bigint, account: `0x${string}`): Promise<boolean> => {
    const raw = await publicClient.readContract({
      address: accessManager,
      abi: accessManagerAbi,
      functionName: "hasRole",
      args: [roleId, account]
    });
    return Array.isArray(raw) ? Boolean(raw[0]) : Boolean(raw);
  };
  const hasAdmin = (account: `0x${string}`) => hasRoleId(ADMIN_ROLE_ID, account);
  const timelockAdminDelay = async (): Promise<number | undefined> => {
    const raw = await publicClient.readContract({ address: accessManager, abi: accessManagerAbi, functionName: "hasRole", args: [ADMIN_ROLE_ID, targets.timelock] });
    return Array.isArray(raw) ? Number(raw[1] ?? 0) : undefined;
  };
  const [deployer, timelock, bootstrapCoordinator] = await Promise.all([
    hasAdmin(targets.deployer),
    hasAdmin(targets.timelock),
    targets.bootstrapCoordinator ? hasAdmin(targets.bootstrapCoordinator) : Promise.resolve(undefined)
  ]);
  // Only when requested (the handoff screen): an unreadable minter role then fails the read instead of being skipped.
  const hasAnyGrant = async (roleId: bigint, account: `0x${string}`): Promise<boolean> => {
    const access = (await publicClient.readContract({ address: accessManager, abi: accessManagerAbi, functionName: "getAccess", args: [roleId, account] })) as readonly [bigint | number, ...unknown[]];
    return BigInt(access[0]) !== 0n;
  };
  const deployerMinter = targets.checkMinter ? await hasAnyGrant(ROLES.MEMBERSHIP_TOKEN_MINTER_ROLE, targets.deployer) : undefined;
  const deployerAdminGrant = targets.checkAdminGrant ? await hasAnyGrant(ADMIN_ROLE_ID, targets.deployer) : undefined;
  const deployerApprover = targets.checkApprover ? await hasAnyGrant(ROLES.CREDENTIAL_MANAGER_APPROVER_ROLE, targets.deployer) : undefined;
  const timelockAdminDelayValue = timelock ? await timelockAdminDelay() : undefined;
  const timelockRoles = targets.governor
    ? await readTimelockRoleHolders(publicClient, targets.timelock, targets.governor, targets.deployer).catch(
        () => undefined
      )
    : undefined;
  return {
    deployer,
    timelock,
    ...(bootstrapCoordinator === undefined ? {} : { bootstrapCoordinator }),
    ...(deployerMinter === undefined ? {} : { deployerMinter }),
    ...(deployerApprover === undefined ? {} : { deployerApprover }),
    ...(deployerAdminGrant === undefined ? {} : { deployerAdminGrant }),
    ...(timelockAdminDelayValue ? { timelockAdminDelay: timelockAdminDelayValue } : {}),
    ...(timelockRoles ? { timelockRoles } : {})
  };
}

export async function readVerificationSnapshot(
  source: PublicClient,
  chainId: number,
  communityId: number,
  deploymentAddresses?: DeploymentRunAddresses,
  authorityProbe?: Omit<AuthorityProbeTargets, "timelock"> & { timelock?: `0x${string}` },
  /**
   * What this run must prove. `eoaTreasury` is the explicit opt-out of the Safe flow; `guardians` are the accounts that
   * must hold TREASURY_GUARDIAN_ROLE (the wizard passes the ones it granted).
   */
  expectations?: { /** Asks only once for the history of role grants, for a check that nothing depends on. */ quickHistory?: boolean; eoaTreasury?: boolean; /** Mid-handoff: the Safe already belongs to this account (the timelock) while the wallet still holds ADMIN. */ safeOwner?: `0x${string}`; guardians?: readonly `0x${string}`[]; arbitrator?: `0x${string}`; investmentArbitrator?: `0x${string}`; workOffersArbitrator?: `0x${string}` }
): Promise<VerificationSnapshot> {
  const publicClient = steadyClient(source);
  const unreadable: NonNullable<VerificationSnapshot["unreadable"]> = [];
  const communityRegistry = getContractAddress("communityRegistry", chainId);
  const modules = (await publicClient.readContract({
    address: communityRegistry,
    abi: communityRegistryAbi,
    functionName: "getCommunityModules",
    args: [BigInt(communityId)]
  })) as {
    requestHub: `0x${string}`;
    engagementsManager: `0x${string}`;
    positionManager: `0x${string}`;
    credentialManager: `0x${string}`;
    investmentCohortManager: `0x${string}`;
    cohortRegistry?: `0x${string}`;
    valuableActionRegistry: `0x${string}`;
    verifierPowerToken: `0x${string}`;
    revenueRouter: `0x${string}`;
    marketplace: `0x${string}`;
    treasuryVault: `0x${string}`;
    treasuryAdapter?: `0x${string}`;
    commerceDisputes?: `0x${string}`;
    storeCatalog?: `0x${string}`;
    positionSanctions?: `0x${string}`;
    housingManager?: `0x${string}`;
  };

  // These modules have no run-scoped fallback: a zero entry means the registry wiring step never completed.
  for (const name of ["verifierPowerToken", "requestHub", "valuableActionRegistry"] as const) {
    if (!modules[name] || modules[name].toLowerCase() === ZERO_ADDRESS) {
      throw new Error(
        `Community ${communityId} has no module registered for ${name}: the registry wiring step did not complete`
      );
    }
  }

  const engagementsFromRegistry = modules.engagementsManager;
  const positionManagerFromRegistry = modules.positionManager;
  const credentialManagerFromRegistry = modules.credentialManager;
  const investmentCohortManagerFromRegistry = modules.investmentCohortManager;
  const valuableActionRegistry = modules.valuableActionRegistry;
  const verifierPowerToken = modules.verifierPowerToken;
  const revenueRouterFromRegistry = modules.revenueRouter;
  const marketplaceFromRegistry = modules.marketplace;

  const accessManager = (deploymentAddresses?.accessManager ??
    ((await publicClient.readContract({
      address: valuableActionRegistry,
      abi: ACCESS_MANAGED_AUTHORITY_ABI,
      functionName: "authority"
    })) as `0x${string}`)) as `0x${string}`;

  const marketplace =
    (marketplaceFromRegistry && marketplaceFromRegistry !== "0x0000000000000000000000000000000000000000"
      ? marketplaceFromRegistry
      : deploymentAddresses?.marketplace) as `0x${string}` | undefined;
  if (!marketplace) {
    throw new Error(
      "Missing marketplace module address (registry/run-scoped)."
    );
  }

  const positionManager =
    (positionManagerFromRegistry && positionManagerFromRegistry !== "0x0000000000000000000000000000000000000000"
      ? positionManagerFromRegistry
      : deploymentAddresses?.positionManager) as `0x${string}` | undefined;
  if (!positionManager) {
    throw new Error(
      "Missing positionManager module address (registry/run-scoped)."
    );
  }

  const engagements =
    (engagementsFromRegistry && engagementsFromRegistry !== "0x0000000000000000000000000000000000000000"
      ? engagementsFromRegistry
      : deploymentAddresses?.engagements) as `0x${string}` | undefined;
  if (!engagements) {
    throw new Error(
      "Missing engagements module address (registry/run-scoped)."
    );
  }

  const credentialManager =
    (credentialManagerFromRegistry && credentialManagerFromRegistry !== "0x0000000000000000000000000000000000000000"
      ? credentialManagerFromRegistry
      : deploymentAddresses?.credentialManager) as `0x${string}` | undefined;
  if (!credentialManager) {
    throw new Error(
      "Missing credentialManager module address (registry/run-scoped)."
    );
  }

  const investmentCohortManager =
    (investmentCohortManagerFromRegistry && investmentCohortManagerFromRegistry !== "0x0000000000000000000000000000000000000000"
      ? investmentCohortManagerFromRegistry
      : deploymentAddresses?.investmentCohortManager) as `0x${string}` | undefined;
  if (!investmentCohortManager) {
    throw new Error(
      "Missing investmentCohortManager module address (registry/run-scoped)."
    );
  }

  const revenueRouter =
    revenueRouterFromRegistry && revenueRouterFromRegistry !== "0x0000000000000000000000000000000000000000"
      ? revenueRouterFromRegistry
      : ((await publicClient.readContract({
          address: marketplace,
          abi: marketplaceAbi,
          functionName: "revenueRouter"
        })) as `0x${string}`);

  const vptInitializedRaw = await publicClient.readContract({
    address: verifierPowerToken,
    abi: verifierPowerTokenAbi,
    functionName: "communityInitialized"
  });

  const commerceDisputes = modules.commerceDisputes ?? deploymentAddresses?.commerceDisputes;
  const storeCatalog = modules.storeCatalog ?? deploymentAddresses?.storeCatalog;
  const positionSanctions = modules.positionSanctions ?? deploymentAddresses?.positionSanctions;

  const [
    rrPosRoleRaw,
    rrDistributorRaw,
    disputesCallerRaw,
    housingCallerRaw,
    vaIssuerPositionManagerRaw,
    vaIssuerInvestmentCohortManagerRaw,
    vaIssuerCredentialManagerRaw,
    verifierManagerCallerRaw,
    cohortRevenueRouterRaw,
    cohortInvestmentRecorderRaw,
    membershipMinterRaw,
    valuableActionSbtManagerRaw,
    communityActiveRaw,
    treasuryRaw
  ] =
    await Promise.all([
      publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.REVENUE_ROUTER_POSITION_MANAGER_ROLE, positionManager]
      }),
      publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.REVENUE_ROUTER_DISTRIBUTOR_ROLE, marketplace]
      }),
      publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.COMMERCE_DISPUTES_HOLDER_ROLE, commerceDisputes ?? ZERO_ADDRESS]
      }),
      publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.HOUSING_MARKETPLACE_CALLER_ROLE, marketplace]
      }),
      publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, positionManager]
      }),
      publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, investmentCohortManager]
      }),
      publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, credentialManager]
      }),
      publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.VERIFIER_MANAGER_CALLER_ROLE, engagements]
      }),
      publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.COHORT_REVENUE_ROUTER_ROLE, revenueRouter]
      }),
      publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.COHORT_INVESTMENT_RECORDER_ROLE, investmentCohortManager]
      }),
      publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.MEMBERSHIP_TOKEN_MINTER_ROLE, engagements]
      }),
      publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.VALUABLE_ACTION_SBT_MANAGER_ROLE, valuableActionRegistry]
      }),
      publicClient
        .readContract({
          address: (storeCatalog ?? ZERO_ADDRESS) as `0x${string}`,
          abi: STORE_CATALOG_ABI,
          functionName: "communityActive"
        })
        .catch(() => false),
      publicClient.readContract({
        address: revenueRouter,
        abi: revenueRouterAbi,
        functionName: "communityTreasuries"
      })
    ]);

  const pickBool = (value: unknown): boolean => {
    if (typeof value === "boolean") return value;
    if (Array.isArray(value) && typeof value[0] === "boolean") return value[0];
    return false;
  };

  const vptInitialized = pickBool(vptInitializedRaw);
  const rrPosRole = pickBool(rrPosRoleRaw);
  const verifierManagerCallerEngagements = pickBool(verifierManagerCallerRaw);
  const rrDistributor = pickBool(rrDistributorRaw);
  const disputesCaller = pickBool(disputesCallerRaw);
  const cohortRevenueRouter = pickBool(cohortRevenueRouterRaw);
  const housingCaller = pickBool(housingCallerRaw);
  const cohortInvestmentRecorder = pickBool(cohortInvestmentRecorderRaw);
  const vaIssuerPositionManager = pickBool(vaIssuerPositionManagerRaw);
  const vaIssuerInvestmentCohortManager = pickBool(vaIssuerInvestmentCohortManagerRaw);
  const vaIssuerCredentialManager = pickBool(vaIssuerCredentialManagerRaw);
  const membershipMinterEngagements = pickBool(membershipMinterRaw);
  const vaSbtManagerRegistry = pickBool(valuableActionSbtManagerRaw);
  const communityActive = pickBool(communityActiveRaw);
  const treasury = typeof treasuryRaw === "string" ? treasuryRaw : "0x0000000000000000000000000000000000000000";

  let authority: AuthorityAdminHolders | undefined;
  if (authorityProbe) {
    const timelock = authorityProbe.timelock ?? deploymentAddresses?.timelock;
    if (!timelock) {
      throw new Error("Missing timelock address (run-scoped) for authority-mode verification.");
    }
    const governor = authorityProbe.governor ?? deploymentAddresses?.governor;
    authority = await readAuthorityAdminHolders(publicClient, accessManager, { ...authorityProbe, timelock, governor });
  }

  // SHI-236: the member credential type exists and the deployer holds the member SBT (fail closed when unreadable).
  let membership: VerificationSnapshot["membership"];
  if (authorityProbe) {
    try {
      const memberCourse = await publicClient.readContract({
        address: credentialManager,
        abi: credentialManagerAbi,
        functionName: "MEMBER_COURSE"
      });
      const course = (await publicClient.readContract({
        address: credentialManager,
        abi: credentialManagerAbi,
        functionName: "getCourse",
        args: [memberCourse]
      })) as { exists: boolean };
      const isMember = await publicClient.readContract({
        address: credentialManager,
        abi: credentialManagerAbi,
        functionName: "isMember",
        args: [authorityProbe.deployer]
      });
      membership = { typeDefined: Boolean(course.exists), deployerIsMember: Boolean(isMember) };
    } catch {
      membership = { typeDefined: false, deployerIsMember: false };
    }
  }

  // SHI-284: Engagements mints verified-engagement SBTs through the registry, which needs the issuer role.
  let vaIssuerEngagements: boolean | undefined;
  try {
    vaIssuerEngagements = pickBool(
      await publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, engagements]
      })
    );
  } catch {
    vaIssuerEngagements = undefined;
    unreadable.push("vaIssuerEngagements");
  }

  // SHI-286: the registry admin set must be exactly the timelock after the governance handoff.
  let registryAdmin: VerificationSnapshot["registryAdmin"];
  if (authorityProbe) {
    try {
      const timelockAddress = (authorityProbe.timelock ?? deploymentAddresses?.timelock) as `0x${string}`;
      const [timelockIsAdmin, deployerIsAdmin, adminCount] = await Promise.all([
        publicClient.readContract({ address: communityRegistry, abi: COMMUNITY_REGISTRY_ABI, functionName: "communityAdmins", args: [BigInt(communityId), timelockAddress] }),
        publicClient.readContract({ address: communityRegistry, abi: COMMUNITY_REGISTRY_ABI, functionName: "communityAdmins", args: [BigInt(communityId), authorityProbe.deployer] }),
        publicClient.readContract({ address: communityRegistry, abi: COMMUNITY_REGISTRY_ABI, functionName: "communityAdminCount", args: [BigInt(communityId)] })
      ]);
      registryAdmin = { timelockIsAdmin: Boolean(timelockIsAdmin), deployerIsAdmin: Boolean(deployerIsAdmin), adminCount: Number(adminCount) };
    } catch {
      registryAdmin = undefined;
      unreadable.push("registryAdmin");
    }
  }

  // SHI-245: the treasury Safe is read live against what the run created (a swapped owner, guard or singleton fails).
  // A Safe-flow run that recorded no Safe/guard is reported as expected-but-absent, which fails (never skipped).
  const treasuryExpected = !expectations?.eoaTreasury;
  let treasurySafe: VerificationSnapshot["treasury"];
  if (treasuryExpected && deploymentAddresses?.treasurySafe && deploymentAddresses.treasuryGuard) {
    const safeAddress = deploymentAddresses.treasurySafe;
    const guardAddress = deploymentAddresses.treasuryGuard;
    const timelockAddress = (authorityProbe?.timelock ?? deploymentAddresses.timelock) as `0x${string}`;
    const governanceHandedOff = Boolean(authority?.timelock);
    const lower = (value: unknown) => String(value).toLowerCase();
    let safeConfig: { ok: boolean; reason?: string };
    try {
      const constants = loadSafeConstants(chainId);
      await assertSafeConfig(publicClient, safeAddress, {
        singleton: constants.safeL2,
        owners: [expectations?.safeOwner ?? (governanceHandedOff ? timelockAddress : (authorityProbe?.deployer as `0x${string}`))],
        threshold: 1,
        fallbackHandler: constants.fallbackHandler,
        guard: guardAddress,
        moduleGuard: guardAddress,
        noModules: true
      });
      safeConfig = { ok: true };
    } catch (error) {
      safeConfig = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    const attempt = async <T,>(read: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await read();
      } catch {
        return fallback;
      }
    };
    const adapterGuardSet = await attempt(
      async () =>
        lower(await publicClient.readContract({ address: deploymentAddresses.treasuryAdapter, abi: TREASURY_ADAPTER_ABI, functionName: "guard" })) ===
        lower(guardAddress),
      false
    );
    // every consumer of the treasury points at the guarded Safe (parity with the Hardhat VERIFY)
    const consumersAreSafe = {
      registryVault: lower(modules.treasuryVault) === lower(safeAddress),
      revenueRouter: await attempt(
        async () => lower(await publicClient.readContract({ address: revenueRouterFromRegistry, abi: revenueRouterAbi, functionName: "communityTreasuries" })) === lower(safeAddress),
        false
      )
    };
    const guardBoundToTimelock = await attempt(
      async () => lower(await publicClient.readContract({ address: guardAddress, abi: TREASURY_POLICY_GUARD_ABI, functionName: "timelock" })) === lower(timelockAddress),
      false
    );
    const guardPinsHelper = await attempt(async () => {
      const helperArtifact = (await import("./bundled-contracts/SafeHandoffHelper.json")) as unknown as {
        default?: { deployedBytecode: `0x${string}` };
        deployedBytecode?: `0x${string}`;
      };
      const bytecode = (helperArtifact.default ?? helperArtifact).deployedBytecode;
      if (!bytecode) return false;
      const pinned = await publicClient.readContract({ address: guardAddress, abi: TREASURY_POLICY_GUARD_ABI, functionName: "handoffHelperCodehash" });
      const helper = await publicClient.readContract({ address: guardAddress, abi: TREASURY_POLICY_GUARD_ABI, functionName: "handoffHelper" });
      return lower(pinned) === lower(keccak256(bytecode)) && lower(helper) === lower(deploymentAddresses.safeHandoffHelper ?? "");
    }, false);
    const missingGuardians: string[] = [];
    for (const guardian of expectations?.guardians ?? []) {
      const held = await attempt(
        async () =>
          pickBool(
            await publicClient.readContract({ address: accessManager, abi: accessManagerAbi, functionName: "hasRole", args: [ROLES.TREASURY_GUARDIAN_ROLE, guardian] })
          ),
        false
      );
      if (!held) missingGuardians.push(guardian);
    }
    treasurySafe = {
      safeConfig,
      guardInstalled: safeConfig.ok,
      adapterGuardSet,
      consumersAreSafe,
      guardBoundToTimelock,
      guardPinsHelper,
      missingGuardians,
      // Role holders cannot be listed on-chain, so this is the configured list: empty means nobody was granted.
      noGuardians: expectations?.guardians?.length === 0
    };
  }

  // Commerce wiring: each fact is read on its own and fails closed.
  const paymentToken = (await publicClient.readContract({ address: marketplace, abi: marketplaceAbi, functionName: "usdc" }).catch(() => ZERO_ADDRESS)) as `0x${string}`;
  const holds = async (read: () => Promise<unknown>, expected: string | boolean | undefined): Promise<boolean> => {
    try {
      const value = await read();
      return expected !== undefined && String(value).toLowerCase() === String(expected).toLowerCase();
    } catch {
      return false;
    }
  };
  const disputesAt = (functionName: string) => () =>
    publicClient.readContract({ address: commerceDisputes as `0x${string}`, abi: COMMERCE_DISPUTES_ABI, functionName });
  const roleHeld = async (role: bigint, account: string | undefined): Promise<boolean> =>
    account
      ? holds(
          async () =>
            ((await publicClient.readContract({
              address: accessManager,
              abi: accessManagerAbi,
              functionName: "hasRole",
              args: [role, account]
            })) as readonly [boolean, number])[0],
          true
        )
      : false;
  const disputesResolver = await roleHeld(ROLES.COMMERCE_DISPUTES_RESOLVER_ROLE, commerceDisputes);
  const storeCheckout = await roleHeld(ROLES.STORE_CHECKOUT_CALLER_ROLE, marketplace);
  const sanctionsRole = await roleHeld(ROLES.REVENUE_ROUTER_SANCTIONS_ROLE, positionSanctions);
  const readTreasuryAdapter = (functionName: string, args: readonly unknown[]) => () =>
    publicClient.readContract({
      address: (nonZero(modules.treasuryAdapter) ?? nonZero(deploymentAddresses?.treasuryAdapter) ?? ZERO_ADDRESS) as `0x${string}`,
      abi: TREASURY_ADAPTER_ABI,
      functionName,
      args
    });
  // The guard refuses every call to an allowed token, also a registered one.
  const treasuryCallAllowed = async (target: string, selector: `0x${string}`) =>
    (await holds(readTreasuryAdapter("callAllowed", [target, selector]), true)) &&
    (await holds(readTreasuryAdapter("tokenAllowed", [target]), false));
  const commerce: NonNullable<VerificationSnapshot["commerce"]> = {
    paymentTokenSet: await holds(
      () => publicClient.readContract({ address: marketplace, abi: marketplaceAbi, functionName: "usdc" }),
      paymentToken
    ),
    paymentTokenRoutable: await holds(
      () =>
        publicClient.readContract({
          address: revenueRouter,
          abi: revenueRouterAbi,
          functionName: "supportedTokens",
          args: [paymentToken]
        }),
      true
    ),
    // SHI-352: without it the treasury's part of the sales stays in the router until a vote allows the call.
    treasuryCanCollect: await treasuryCallAllowed(revenueRouter, WITHDRAW_TREASURY_SELECTOR),
    housingStockProvider: await holds(
      () =>
        publicClient.readContract({
          address: (storeCatalog ?? ZERO_ADDRESS) as `0x${string}`,
          abi: STORE_CATALOG_ABI,
          functionName: "stockProviders",
          args: [modules.housingManager ?? deploymentAddresses?.housingManager ?? ZERO_ADDRESS]
        }),
      true
    ),
    disputeReceiverSet: await holds(disputesAt("disputeReceiver"), marketplace),
    ...(expectations?.arbitrator ? { arbitratorSet: await holds(disputesAt("arbitrator"), expectations.arbitrator) } : {})
  };

  // SHI-333 investor wiring: read only when the run has a cohort registry; each fact fails closed.
  const cohortRegistry = nonZero(modules.cohortRegistry) ?? nonZero(deploymentAddresses?.cohortRegistry);
  let investors: VerificationSnapshot["investors"];
  let investorApproval = nonZero(deploymentAddresses?.investorApproval);
  if (cohortRegistry) {
    const registryAt = (functionName: string) => () =>
      publicClient.readContract({ address: cohortRegistry, abi: COHORT_REGISTRY_ABI, functionName });
    const marketplaceAt = (functionName: string) => () =>
      publicClient.readContract({ address: marketplace, abi: marketplaceAbi, functionName });
    // The deployed approval contract is the run's record; without one, the registry's must be set and shared.
    const expectedApproval =
      nonZero(deploymentAddresses?.investorApproval) ??
      nonZero(String(await registryAt("investorApproval")().catch(() => ZERO_ADDRESS)));
    investorApproval = expectedApproval;
    investors = {
      registryRouter: await holds(registryAt("revenueRouter"), revenueRouter),
      registryCohortManager: await holds(registryAt("cohortManager"), investmentCohortManager),
      registryApproval: await holds(registryAt("investorApproval"), expectedApproval),
      marketplaceApproval: await holds(marketplaceAt("investorApproval"), expectedApproval),
      marketplaceRouter: await holds(marketplaceAt("revenueRouter"), revenueRouter),
      objectionRole: await roleHeld(ROLES.INVESTOR_APPROVAL_OBJECTION_ROLE, marketplace),
      ...(expectations?.investmentArbitrator
        ? {
            arbitratorSet: await holds(
              () =>
                publicClient.readContract({
                  address: investmentCohortManager,
                  abi: INVESTMENT_COHORT_MANAGER_ABI,
                  functionName: "arbitrator"
                }),
              expectations.investmentArbitrator
            )
          }
        : {})
    };
  }

  // SHI-337 work offers. Skipped only when the chain says the community has no module and the run deployed none; an
  // unreadable registry counts as "not registered".
  const deployedWorkOffers = nonZero(deploymentAddresses?.workOffers);
  const registeredWorkOffers = await readExtensionModule(publicClient, communityRegistry, communityId, WORK_OFFERS_KEY).catch(() => null);
  let workOffers: VerificationSnapshot["workOffers"];
  if (deployedWorkOffers || registeredWorkOffers !== undefined) {
    const offers = deployedWorkOffers ?? registeredWorkOffers ?? ZERO_ADDRESS;
    const arbitrator = expectations?.workOffersArbitrator;
    workOffers = {
      registered: registeredWorkOffers?.toLowerCase() === offers.toLowerCase(),
      treasuryCallAllowed: await treasuryCallAllowed(offers, WORK_OFFERS_PUBLISH_SELECTOR),
      ...(arbitrator
        ? {
            arbitratorSet: await holds(
              () => publicClient.readContract({ address: offers as `0x${string}`, abi: WORK_OFFERS_ABI, functionName: "arbitrator" }),
              arbitrator
            )
          }
        : {})
    };
  }

  const known = [
    ...Object.values(deploymentAddresses ?? {}),
    ...Object.values(modules),
    authorityProbe?.deployer,
    authorityProbe?.timelock,
    authorityProbe?.governor,
    authorityProbe?.bootstrapCoordinator,
    authorityProbe?.formerAdmin
  ].filter((value): value is `0x${string}` => typeof value === "string" && /^0x[a-fA-F0-9]{40}$/.test(value));

  // SHI-348 jury randomness. Skipped only when the run deployed none and the code of Engagements proves it needs none.
  const deployedJury = nonZero(deploymentAddresses?.juryRandomness);
  const timelock = nonZero(authorityProbe?.timelock) ?? nonZero(deploymentAddresses?.timelock);
  const governor = nonZero(authorityProbe?.governor) ?? nonZero(deploymentAddresses?.governor);
  const checksJury = Boolean(deployedJury) || !(await engagementsPredatesJuryRandomness(publicClient, engagements));
  const checksAuthority = Boolean(authorityProbe && timelock && governor);
  const grants: RoleGrants =
    checksJury || checksAuthority
      ? await readRoleGrants(publicClient, { accessManager, ...(timelock ? { timelock } : {}), parts: !expectations?.quickHistory })
      : { accounts: () => [] };
  const juryRandomness: VerificationSnapshot["juryRandomness"] =
    !checksJury
      ? undefined
      : await readJuryRandomnessProblems(publicClient, {
          chainId,
          accessManager,
          engagements,
          ...(deployedJury ? { juryRandomness: deployedJury as `0x${string}` } : {}),
          grants,
          known
        });
  const otherAuthority: VerificationSnapshot["otherAuthority"] =
    authorityProbe && timelock && governor
      ? await readOtherAuthorityHolders(publicClient, {
          accessManager,
          timelock,
          governor,
          grants,
          known,
          wallet: authorityProbe.deployer,
          // Their own checks cover these
          apart: [
            { account: authorityProbe.deployer },
            { account: authorityProbe.bootstrapCoordinator, powers: ["ADMIN_ROLE"] },
            { account: authorityProbe.formerAdmin, powers: ["ADMIN_ROLE", "DEFAULT_ADMIN_ROLE"] }
          ]
        })
      : undefined;

  // SHI-348: the functions of every module, with the registry's address first: that is the one the community uses.
  const usedJury =
    deployedJury ??
    nonZero(
      String(await publicClient.readContract({ address: engagements, abi: ENGAGEMENTS_ABI, functionName: "juryRandomness" }).catch(() => ZERO_ADDRESS))
    );
  const { treasuryVault: _vault, ...registered } = Object.fromEntries(
    Object.entries(modules).filter(([, address]) => typeof address === "string" && nonZero(address))
  );
  const accessWiring = await readAccessWiringProblems(publicClient, {
    accessManager,
    targets: {
      ...deploymentAddresses,
      ...registered,
      engagements,
      marketplace,
      positionManager,
      credentialManager,
      investmentCohortManager,
      revenueRouter,
      ...(timelock ? { timelock } : {}),
      ...(investorApproval ? { investorApproval } : {}),
      ...(registeredWorkOffers ? { workOffers: registeredWorkOffers } : {}),
      ...(usedJury ? { juryRandomness: usedJury } : {})
    }
  });

  // SHI-337: every module must serve this community. One built for another id obeys whoever registered that id.
  const registeredInvites = await readExtensionModule(publicClient, communityRegistry, communityId, MEMBERSHIP_INVITES_KEY).catch(() => null);
  const bindingProblems = describeBindingProblems(
    await readCommunityBindings(
      publicClient,
      withRegistryModules(deploymentAddresses ?? {}, {
        ...modules,
        ...(registeredInvites ? { membershipInvites: registeredInvites } : {}),
        ...(registeredWorkOffers ? { workOffers: registeredWorkOffers } : {})
      })
    ),
    BigInt(communityId),
    communityRegistry
  );
  if (registeredInvites === null) bindingProblems.push("MembershipInvites could not be read");
  const communityBinding: VerificationSnapshot["communityBinding"] =
    bindingProblems.length === 0 ? { ok: true } : { ok: false, reason: bindingProblems.join(", ") };

  // SHI-327: role 16 of the admin wallet (fails closed when unreadable).
  let adminApprover: VerificationSnapshot["adminApprover"];
  if (authorityProbe) {
    let held = false;
    try {
      const raw = (await publicClient.readContract({
        address: accessManager,
        abi: accessManagerAbi,
        functionName: "hasRole",
        args: [ROLES.CREDENTIAL_MANAGER_APPROVER_ROLE, authorityProbe.deployer]
      })) as readonly [boolean, number];
      held = raw[0] === true;
    } catch {
      held = false;
    }
    adminApprover = { held, accessManager, account: authorityProbe.deployer };
  }

  // SHI-231: governance power must exist before the handoff; read it when the run-scoped token is known.
  let membershipTokenSupply: bigint | undefined;
  if (deploymentAddresses?.membershipToken) {
    try {
      const supply = await publicClient.readContract({
        address: deploymentAddresses.membershipToken,
        abi: MEMBERSHIP_TOKEN_ABI,
        functionName: "totalSupply"
      });
      if (typeof supply === "bigint") membershipTokenSupply = supply;
    } catch {
      membershipTokenSupply = undefined;
    }
  }

  return {
    communityId,
    communityBinding,
    ...(authority ? { authority } : {}),
    ...(membershipTokenSupply !== undefined ? { membershipTokenSupply } : {}),
    ...(membership ? { membership } : {}),
    ...(registryAdmin ? { registryAdmin } : {}),
    ...(treasurySafe ? { treasury: treasurySafe } : {}),
    treasuryExpected,
    ...(unreadable.length > 0 ? { unreadable } : {}),
    modules: {
      valuableActionRegistryMatches:
        valuableActionRegistry.toLowerCase() !== "0x0000000000000000000000000000000000000000"
    },
    vptInitialized,
    roles: {
      rrPositionManager: rrPosRole,
      verifierManagerCallerEngagements,
      rrDistributor: rrDistributor,
      commerceDisputesCaller: disputesCaller && disputesResolver,
      storeCheckoutCaller: storeCheckout,
      positionSanctionsRole: sanctionsRole,
      cohortRevenueRouter,
      housingMarketplaceCaller: housingCaller,
      cohortInvestmentRecorder,
      vaIssuerPositionManager,
      vaIssuerInvestmentCohortManager,
      vaIssuerCredentialManager,
      membershipMinterEngagements,
      vaSbtManagerRegistry,
      ...(vaIssuerEngagements === undefined ? {} : { vaIssuerEngagements })
    },
    marketplaceActive: communityActive,
    commerce,
    ...(investors ? { investors } : {}),
    ...(workOffers ? { workOffers } : {}),
    ...(juryRandomness ? { juryRandomness } : {}),
    accessWiring,
    ...(otherAuthority ? { otherAuthority } : {}),
    unansweredReads: unansweredReads(publicClient),
    ...(adminApprover ? { adminApprover } : {}),
    revenueTreasurySet: treasury.toLowerCase() !== "0x0000000000000000000000000000000000000000"
  };
}
