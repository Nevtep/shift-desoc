import type { Abi, PublicClient } from "viem";

import type { CommunityModules } from "../../hooks/useCommunityModules";
import { getContractAddress } from "../contracts";
import {
  COMMERCE_DISPUTES_ABI,
  COMMUNITY_REGISTRY_ABI,
  INVESTMENT_COHORT_MANAGER_ABI,
  MEMBERSHIP_TOKEN_ABI,
  SHIFT_ACCESS_MANAGER_ABI,
  SHIFT_TIMELOCK_ABI,
  TREASURY_ADAPTER_ABI,
  TREASURY_POLICY_GUARD_ABI,
  WORK_OFFERS_ABI,
} from "../deploy/compiled-abis";
import { accessRoleId } from "../deploy/access-matrix";
import { readPowersOfOthers, reasonsToStop } from "../deploy/handoff-guard";
import { engagementsPredatesJuryRandomness } from "../deploy/jury-randomness";
import { readVerificationSnapshot } from "../deploy/onchain";
import { SAFE_ABI } from "../deploy/safe-treasury";
import { WORK_OFFERS_KEY, readExtensionModule } from "../community-extension-modules";
import { completeTreasuryHandoff } from "../deploy/safe-treasury-steps";
import { steadyClient } from "../deploy/steady-client";
import type { AuthorityMode, DeploymentRunAddresses, VerificationCheckResult } from "../deploy/types";
import { allVerificationChecksPassed, evaluateVerificationSnapshot } from "../deploy/verification";
import coordinationLayerFactoryArtifact from "../../abis/CoordinationLayerFactory.json" assert { type: "json" };
import credentialManagerArtifact from "../../abis/CredentialManager.json" assert { type: "json" };
import type { ArbitratorKind, HandoffAddresses, HandoffChainState, HandoffStep } from "./plan";

type Address = `0x${string}`;
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const ADMIN_ROLE_ID = 0n;
const CREDENTIAL_MANAGER_ABI = credentialManagerArtifact.abi as Abi;
const COORDINATION_LAYER_FACTORY_ABI = coordinationLayerFactoryArtifact.abi as Abi;
const lower = (v: string) => v.toLowerCase();
const isZero = (v: string) => lower(v) === ZERO;

/** Role ids that live on a contract as constant getters; the plan carries their name and the runner reads the value. */
const CONSTANT_GETTERS = new Set(["PROPOSER_ROLE", "EXECUTOR_ROLE", "CANCELLER_ROLE", "DEFAULT_ADMIN_ROLE", "MEMBER_COURSE"]);

export type WiringReader = (mode: AuthorityMode, ctx: HandoffReadContext) => Promise<VerificationCheckResult[]>;

export type HandoffReadContext = {
  chainId: number;
  communityId: number;
  wallet: Address;
  modules: CommunityModules;
  /** The community creator (original staging admin) from the indexer; null when it could not be identified (fails closed). */
  formerAdmin: Address | null;
  communityRegistry?: Address;
  /** Defaults to the configured factory, which remembers the last layer each wallet deployed. */
  coordinationLayerFactory?: Address;
  /** Test seam: defaults to the shared on-chain snapshot reader + `evaluateVerificationSnapshot`. */
  readWiring?: WiringReader;
};

function requireModule(value: Address | undefined, name: string): Address {
  if (!value) throw new Error(`Community module ${name} is not resolved`);
  return value;
}

async function resolveAddresses(publicClient: PublicClient, ctx: HandoffReadContext): Promise<HandoffAddresses> {
  const m = ctx.modules;
  const addresses: HandoffAddresses = {
    accessManager: requireModule(m.accessManager, "accessManager"),
    membershipToken: requireModule(m.membershipToken, "membershipToken"),
    timelock: requireModule(m.timelock, "timelock"),
    governor: requireModule(m.governor, "governor"),
    communityRegistry: ctx.communityRegistry ?? getContractAddress("communityRegistry", ctx.chainId),
    ...(m.credentialManager ? { credentialManager: m.credentialManager } : {}),
    ...(m.engagementsManager ? { engagements: m.engagementsManager } : {}),
  };
  // Treasury mode is established from the vault itself, never assumed. A discovery failure propagates: an unreadable Safe must
  // never be treated as an EOA treasury (the Safe ownership transfer would be skipped).
  const vault = m.treasuryVault;
  if (vault && !isZero(vault)) {
    const guard = m.treasuryAdapter
      ? ((await publicClient.readContract({ address: m.treasuryAdapter, abi: TREASURY_ADAPTER_ABI, functionName: "guard" })) as Address)
      : ZERO;
    if (guard && !isZero(guard)) {
      const helper = (await publicClient.readContract({ address: guard, abi: TREASURY_POLICY_GUARD_ABI, functionName: "handoffHelper" })) as Address;
      if (!helper || isZero(helper)) throw new Error("The treasury guard has no pinned SafeHandoffHelper: the Safe handoff cannot be planned");
      return { ...addresses, treasurySafe: vault, treasuryGuard: guard, safeHandoffHelper: helper };
    }
    // No guard recorded: the vault is an EOA only when it has no code. A contract vault must be a Safe owned exactly by the timelock.
    const code = await publicClient.getBytecode({ address: vault });
    if (code && code !== "0x") {
      let owners: readonly string[];
      let threshold: number;
      try {
        owners = (await publicClient.readContract({ address: vault, abi: SAFE_ABI, functionName: "getOwners" })) as readonly string[];
        threshold = Number(await publicClient.readContract({ address: vault, abi: SAFE_ABI, functionName: "getThreshold" }));
      } catch {
        throw new Error("The treasury vault is a contract that could not be read as a Safe: refusing to treat it as an EOA treasury");
      }
      const timelockOwns = owners.length === 1 && lower(owners[0]) === lower(addresses.timelock) && threshold === 1;
      if (!timelockOwns) {
        throw new Error("The treasury vault is a Safe without a policy guard and it is not owned exactly by the timelock: the Safe handoff cannot be planned");
      }
    }
  }
  return addresses;
}

/**
 * SHI-337: tells apart a community whose setup stopped before registering its WorkOffers module from one deployed before
 * the module existed. The proof is the factory's record of the wallet's last coordination layer: the same RequestHub as
 * this community plus a WorkOffers. Without that record ("absent") the chain cannot rule out an interrupted setup, so the
 * plan asks the user to accept it. Undefined when the registry cannot be read: the wiring checks already fail on that.
 */
async function readWorkOffersStatus(
  publicClient: PublicClient,
  ctx: HandoffReadContext,
  communityRegistry: Address,
): Promise<HandoffChainState["workOffers"]> {
  let registered: Address | undefined;
  try {
    registered = await readExtensionModule(publicClient, communityRegistry, ctx.communityId, WORK_OFFERS_KEY);
  } catch {
    return undefined;
  }
  if (registered) return { status: "registered", address: registered };
  const requestHub = ctx.modules.requestHub;
  if (!requestHub || isZero(requestHub)) return { status: "absent" };
  for (const caller of new Set([ctx.wallet, ...(ctx.formerAdmin ? [ctx.formerAdmin] : [])])) {
    try {
      const [deployedHub, , , workOffers] = (await publicClient.readContract({
        address: ctx.coordinationLayerFactory ?? getContractAddress("coordinationLayerFactory", ctx.chainId),
        abi: COORDINATION_LAYER_FACTORY_ABI,
        functionName: "lastDeploymentByCaller",
        args: [caller],
      })) as readonly Address[];
      if (lower(deployedHub) === lower(requestHub) && !isZero(workOffers)) return { status: "interrupted", address: workOffers };
    } catch {
      // No record to prove it: the user is asked below instead of being told it is fine.
    }
  }
  return { status: "absent" };
}

/** A setup that stopped before `setArbitrator` looks the same as a community that chose none, so the user decides. */
async function readUnsetArbitrators(publicClient: PublicClient, modules: CommunityModules, workOffers?: Address): Promise<ArbitratorKind[]> {
  const candidates: Array<[ArbitratorKind, Address | undefined, Abi]> = [
    ["commerce", modules.commerceDisputes, COMMERCE_DISPUTES_ABI as Abi],
    ["investment", modules.investmentCohortManager, INVESTMENT_COHORT_MANAGER_ABI as Abi],
    ["workOffers", workOffers, WORK_OFFERS_ABI as Abi],
  ];
  const unset = await Promise.all(
    candidates.map(async ([kind, address, abi]) => {
      if (!address || isZero(address)) return [];
      const arbitrator = (await publicClient.readContract({ address, abi, functionName: "arbitrator" }).catch(() => ZERO)) as Address;
      return isZero(arbitrator) ? [kind] : [];
    }),
  );
  return unset.flat();
}

async function defaultReadWiring(
  publicClient: PublicClient,
  mode: AuthorityMode,
  ctx: HandoffReadContext,
  addresses: HandoffAddresses,
  safeOwner?: Address,
): Promise<VerificationCheckResult[]> {
  const m = ctx.modules;
  // SHI-337: an extension module, so it is not in `modules`. When the registry cannot be read the snapshot below reports it.
  const workOffers = await readExtensionModule(publicClient, addresses.communityRegistry, ctx.communityId, WORK_OFFERS_KEY).catch(
    () => undefined,
  );
  // Every module it has, so the snapshot reads all their functions (the canonical access matrix).
  const present = Object.fromEntries(Object.entries(m).filter(([, address]) => address));
  const run = {
    ...present,
    accessManager: addresses.accessManager,
    membershipToken: addresses.membershipToken,
    timelock: addresses.timelock,
    governor: addresses.governor,
    ...(m.engagementsManager ? { engagements: m.engagementsManager } : {}),
    ...(workOffers ? { workOffers } : {}),
    ...(addresses.treasurySafe
      ? { treasurySafe: addresses.treasurySafe, treasuryGuard: addresses.treasuryGuard, safeHandoffHelper: addresses.safeHandoffHelper }
      : {}),
  } as unknown as DeploymentRunAddresses;
  const snapshot = await readVerificationSnapshot(
    publicClient,
    ctx.chainId,
    ctx.communityId,
    run,
    {
      deployer: ctx.wallet, timelock: addresses.timelock, governor: addresses.governor, checkMinter: true, checkApprover: true, checkAdminGrant: true,
      ...(ctx.formerAdmin ? { formerAdmin: ctx.formerAdmin } : {}),
    },
    { eoaTreasury: !addresses.treasurySafe, ...(safeOwner ? { safeOwner } : {}) },
  );
  // SHI-348: in admin mode the result decides if the handoff may start. After it, a history without an answer only warns.
  const checks = evaluateVerificationSnapshot(snapshot, mode, { beforeHandoff: mode !== "governance_managed" });
  if (mode !== "governance_managed") return checks;

  // Final proof also covers the ORIGINAL admin (creator), who may differ from the connected wallet: it must keep no authority.
  if (!ctx.formerAdmin) {
    return [
      ...checks,
      {
        key: "AUTHORITY_DEPLOYER_ADMIN",
        label: "Former admin could not be identified",
        passed: false,
        failureReason: "Former admin (community creator) could not be identified, so its remaining authority is unverified",
      },
    ];
  }
  if (lower(ctx.formerAdmin) === lower(ctx.wallet)) return checks;
  const creatorSnapshot = await readVerificationSnapshot(
    publicClient,
    ctx.chainId,
    ctx.communityId,
    run,
    { deployer: ctx.formerAdmin, timelock: addresses.timelock, governor: addresses.governor, checkMinter: true, checkApprover: true, checkAdminGrant: true },
    { eoaTreasury: !addresses.treasurySafe, ...(safeOwner ? { safeOwner } : {}) },
  );
  const FORMER_KEYS = new Set(["AUTHORITY_DEPLOYER_ADMIN", "AUTHORITY_DEPLOYER_MINTER", "AUTHORITY_DEPLOYER_APPROVER", "TIMELOCK_DEPLOYER_ADMIN", "TIMELOCK_DEPLOYER_ROLES"]);
  const formerChecks = evaluateVerificationSnapshot(creatorSnapshot, mode)
    .filter((c) => FORMER_KEYS.has(c.key))
    .map((c) => ({ ...c, label: `Former admin ${ctx.formerAdmin}: ${c.label}`, ...(c.failureReason ? { failureReason: `Former admin ${ctx.formerAdmin}: ${c.failureReason}` } : {}) }));
  return [...checks, ...formerChecks];
}

export async function readHandoffState(publicClient: PublicClient, ctx: HandoffReadContext): Promise<HandoffChainState> {
  const addresses = await resolveAddresses(publicClient, ctx);
  const { accessManager, membershipToken, timelock, governor } = addresses;
  const read = <T,>(address: Address, abi: Abi, functionName: string, args?: readonly unknown[]) =>
    publicClient.readContract({ address, abi, functionName, ...(args ? { args } : {}) } as never) as Promise<T>;
  const amRole = (role: bigint, who: Address) =>
    read<readonly [boolean, number]>(accessManager, SHIFT_ACCESS_MANAGER_ABI, "hasRole", [role, who]);
  const amHas = async (role: bigint, who: Address) => Boolean((await amRole(role, who))[0]);
  // hasRole excludes a grant whose delay has not elapsed; such a PENDING grant can still activate later, so any grant
  // (scheduled or active: since != 0) must be removed. Unreadable access fails the read.
  const amGranted = async (role: bigint, who: Address) => {
    const access = await read<readonly [bigint | number, number, number, bigint | number]>(accessManager, SHIFT_ACCESS_MANAGER_ABI, "getAccess", [role, who]);
    return BigInt(access[0]) !== 0n;
  };
  const tlRole = (name: string) => read<`0x${string}`>(timelock, SHIFT_TIMELOCK_ABI, name);
  const tlHas = (role: `0x${string}`, who: Address) => read<boolean>(timelock, SHIFT_TIMELOCK_ABI, "hasRole", [role, who]);

  let timelockAdminExecutionDelay = 0;
  const [walletHasAdmin, timelockHasAdmin, walletHasMinterRole, walletHasApproverRole, totalSupply, walletBalance, walletDelegate] =
    await Promise.all([
      amHas(ADMIN_ROLE_ID, ctx.wallet),
      amRole(ADMIN_ROLE_ID, timelock).then(([held, delay]) => {
        timelockAdminExecutionDelay = Number(delay ?? 0);
        return Boolean(held);
      }),
      amGranted(accessRoleId("MEMBERSHIP_TOKEN_MINTER_ROLE"), ctx.wallet),
      amGranted(accessRoleId("CREDENTIAL_MANAGER_APPROVER_ROLE"), ctx.wallet),
      read<bigint>(membershipToken, MEMBERSHIP_TOKEN_ABI, "totalSupply"),
      read<bigint>(membershipToken, MEMBERSHIP_TOKEN_ABI, "balanceOf", [ctx.wallet]),
      read<Address>(membershipToken, MEMBERSHIP_TOKEN_ABI, "delegates", [ctx.wallet]),
    ]);

  const [proposerRole, executorRole, cancellerRole, adminRole] = await Promise.all([
    tlRole("PROPOSER_ROLE"),
    tlRole("EXECUTOR_ROLE"),
    tlRole("CANCELLER_ROLE"),
    tlRole("DEFAULT_ADMIN_ROLE"),
  ]);
  const [proposer, executor, canceller, walletTimelockAdmin] = await Promise.all([
    tlHas(proposerRole, governor),
    tlHas(executorRole, governor),
    tlHas(cancellerRole, governor),
    tlHas(adminRole, ctx.wallet),
  ]);

  let memberCourse: HandoffChainState["memberCourse"];
  if (addresses.credentialManager) {
    const course = await read<`0x${string}`>(addresses.credentialManager, CREDENTIAL_MANAGER_ABI, "MEMBER_COURSE");
    const info = await read<{ exists: boolean; verifier: Address }>(addresses.credentialManager, CREDENTIAL_MANAGER_ABI, "getCourse", [course]);
    memberCourse = { exists: Boolean(info.exists), verifierIsTimelock: lower(info.verifier) === lower(timelock) };
  }
  const registryAdmin = (who: Address) =>
    read<boolean>(addresses.communityRegistry, COMMUNITY_REGISTRY_ABI, "communityAdmins", [BigInt(ctx.communityId), who]);
  const [timelockIsRegistryAdmin, walletIsRegistryAdmin, registryAdminCount] = await Promise.all([
    registryAdmin(timelock).then(Boolean),
    registryAdmin(ctx.wallet).then(Boolean),
    read<bigint>(addresses.communityRegistry, COMMUNITY_REGISTRY_ABI, "communityAdminCount", [BigInt(ctx.communityId)]).then(BigInt),
  ]);

  // The original creator (former admin): every grant it keeps (pending included) is read; unreadable access fails the read.
  let formerAdmin: Address | undefined;
  let formerAdminAccess: HandoffChainState["formerAdminAccess"];
  if (ctx.formerAdmin) {
    formerAdmin = ctx.formerAdmin;
    if (lower(formerAdmin) !== lower(ctx.wallet)) {
      const [admin, minter, approver, timelockAdmin] = await Promise.all([
        amGranted(ADMIN_ROLE_ID, formerAdmin),
        amGranted(accessRoleId("MEMBERSHIP_TOKEN_MINTER_ROLE"), formerAdmin),
        amGranted(accessRoleId("CREDENTIAL_MANAGER_APPROVER_ROLE"), formerAdmin),
        tlHas(adminRole, formerAdmin),
      ]);
      formerAdminAccess = { admin, minter, approver, timelockAdmin: Boolean(timelockAdmin) };
    }
  }

  let safeHandedOff: boolean | undefined;
  if (addresses.treasurySafe) {
    const owners = await read<readonly string[]>(addresses.treasurySafe, SAFE_ABI, "getOwners");
    const threshold = Number(await read<bigint>(addresses.treasurySafe, SAFE_ABI, "getThreshold"));
    safeHandedOff = owners.length === 1 && lower(owners[0]) === lower(timelock) && threshold === 1;
  }

  // The Safe already belongs to the timelock (interrupted run): verify its full config against that owner, not the wallet.
  const safeOwner = safeHandedOff ? timelock : undefined;
  const readWiring: WiringReader = ctx.readWiring ?? ((mode, c) => defaultReadWiring(publicClient, mode, c, addresses, safeOwner));
  const wiringChecks = await readWiring("admin_managed", ctx);
  const workOffers = await readWorkOffersStatus(publicClient, ctx, addresses.communityRegistry);
  const unsetArbitrators = await readUnsetArbitrators(
    publicClient,
    ctx.modules,
    workOffers?.status === "registered" ? workOffers.address : undefined,
  );

  return {
    communityId: ctx.communityId,
    wallet: ctx.wallet,
    addresses,
    walletHasAdmin,
    timelockHasAdmin,
    walletHasMinterRole,
    walletHasApproverRole,
    totalSupply,
    walletBalance,
    walletDelegate,
    governorTimelockRoles: { proposer, executor, canceller },
    walletTimelockAdmin,
    ...(memberCourse ? { memberCourse } : {}),
    timelockIsRegistryAdmin,
    walletIsRegistryAdmin,
    registryAdminCount,
    timelockAdminExecutionDelay,
    ...(formerAdmin ? { formerAdmin } : {}),
    ...(formerAdminAccess ? { formerAdminAccess } : {}),
    ...(safeHandedOff === undefined ? {} : { safeHandedOff }),
    ...(workOffers ? { workOffers } : {}),
    unsetArbitrators,
    wiringChecks,
  };
}

export type HandoffRunnerDeps = {
  publicClient: PublicClient;
  wallet: Address;
  writeContractAsync: (request: never) => Promise<`0x${string}`>;
  /** The chain the run started on: pinned on every write (the connector would otherwise use its current chain). */
  chainId?: number;
  /** False once the run context (wallet, chain, community, mounted panel) changed: checked right before every submission. */
  isCurrent?: () => boolean;
};

/** Simulate, send the simulated request, wait for a successful receipt. Nothing is sent when the simulation reverts. */
export async function sendSimulatedCall(
  call: { address: Address; abi: Abi; functionName: string; args: readonly unknown[] },
  deps: HandoffRunnerDeps,
): Promise<`0x${string}`> {
  const args = await Promise.all(
    call.args.map(async (arg) =>
      typeof arg === "string" && CONSTANT_GETTERS.has(arg)
        ? deps.publicClient.readContract({ address: call.address, abi: call.abi, functionName: arg } as never)
        : arg,
    ),
  );
  const assertCurrent = () => {
    if (deps.isCurrent && !deps.isCurrent()) throw new Error("The run context changed (wallet, network, community or screen): nothing was sent");
  };
  assertCurrent();
  // Always simulate first: nothing is sent when the simulation reverts.
  const simulation = (await deps.publicClient.simulateContract({
    address: call.address,
    abi: call.abi,
    functionName: call.functionName,
    args,
    account: deps.wallet,
  } as never)) as { request?: unknown };
  assertCurrent();
  const request = { ...((simulation.request ?? call) as object), ...(deps.chainId === undefined ? {} : { chainId: deps.chainId }) };
  const hash = await deps.writeContractAsync(request as never);
  const receipt = (await deps.publicClient.waitForTransactionReceipt({ hash })) as { status?: string };
  if (receipt.status !== "success") throw new Error(`Transaction ${hash} reverted: ${call.functionName}`);
  return hash;
}

const TIMELOCK_POWERS = ["DEFAULT_ADMIN_ROLE", "PROPOSER_ROLE", "CANCELLER_ROLE"] as const;

/**
 * The page read the grants minutes before the wallet signs. With ADMIN_ROLE the wallet can still solve all of it. Without
 * it, only the roles of the timelock: the rest, and a history without an answer, cannot keep an interrupted handoff from
 * finishing, because the whole history was read before ADMIN_ROLE was given up.
 */
async function assertNobodyElseGotPower({ addresses, formerAdmin }: NonNullable<HandoffStep["guard"]>, deps: HandoffRunnerDeps): Promise<void> {
  const client = steadyClient(deps.publicClient);
  const { accessManager, timelock, governor, engagements } = addresses;
  const [isAdmin] = (await client.readContract({
    address: accessManager,
    abi: SHIFT_ACCESS_MANAGER_ABI,
    functionName: "hasRole",
    args: [ADMIN_ROLE_ID, deps.wallet],
  })) as readonly [boolean, number];
  const checksJury = isAdmin && engagements && !(await engagementsPredatesJuryRandomness(client, engagements));
  const powers = await readPowersOfOthers(client, {
    chainId: deps.chainId ?? 0, // only for the settings of the VRF, which the page already checked
    accessManager,
    timelock,
    governor,
    ...(checksJury ? { engagements } : {}),
    ...(isAdmin ? {} : { powers: TIMELOCK_POWERS }),
    known: Object.values(addresses),
    apart: [{ account: deps.wallet }, ...(formerAdmin ? [formerAdmin] : [])],
  });
  const reasons = reasonsToStop(isAdmin ? powers : { ...powers, grants: { accounts: powers.grants.accounts } });
  if (reasons.length > 0) throw new Error(`The handoff stopped: ${reasons.join(". Also, ")}. Solve this and resume the handoff.`);
}

/** Runs one handoff step; returns the confirmed tx hashes. */
export async function runHandoffStep(step: HandoffStep, deps: HandoffRunnerDeps): Promise<`0x${string}`[]> {
  const hashes: `0x${string}`[] = [];
  if (step.kind === "call") {
    if (!step.call) throw new Error(`Step ${step.id} has no call`);
    for (const check of step.prechecks ?? []) {
      const args = await Promise.all(
        check.args.map((arg) =>
          typeof arg === "string" && CONSTANT_GETTERS.has(arg)
            ? deps.publicClient.readContract({ address: check.address, abi: check.abi, functionName: arg } as never)
            : arg,
        ),
      );
      const raw = await deps.publicClient.readContract({ address: check.address, abi: check.abi, functionName: check.functionName, args } as never);
      if (!(Array.isArray(raw) ? Boolean(raw[0]) : Boolean(raw))) {
        throw new Error(`Precheck failed before ${step.id}: the Governor does not hold the timelock ${String(check.args[0])} yet`);
      }
    }
    if (step.precheck) {
      const raw = await deps.publicClient.readContract({ address: step.precheck.address, abi: step.precheck.abi, functionName: step.precheck.functionName, args: step.precheck.args } as never);
      const held = Array.isArray(raw) ? Boolean(raw[0]) : Boolean(raw);
      const delay = Array.isArray(raw) ? Number(raw[1] ?? 0) : 0;
      if (!held) throw new Error(`Precheck failed before ${step.id}: the timelock does not hold ADMIN on-chain yet`);
      if (delay !== 0) throw new Error(`Precheck failed before ${step.id}: the timelock ADMIN grant has an execution delay of ${delay}s`);
    }
    if (step.guard) await assertNobodyElseGotPower(step.guard, deps);
    hashes.push(await sendSimulatedCall(step.call, deps));
    return hashes;
  }
  if (!step.safe) throw new Error("Safe handoff step is missing its addresses");
  if (step.guard) await assertNobodyElseGotPower(step.guard, deps);
  await completeTreasuryHandoff(
    {
      publicClient: deps.publicClient,
      connected: deps.wallet,
      write: async (action) => void hashes.push(await sendSimulatedCall(action as never, deps)),
      deploy: async () => {
        throw new Error("The Safe handoff never deploys contracts");
      },
    },
    step.safe,
  );
  return hashes;
}

export type HandoffVerification = { passed: boolean; failed: VerificationCheckResult[] };

/** Final proof: re-read the chain and evaluate the governance_managed checks (the same ones the wizard uses). */
export async function verifyGovernanceHandoff(publicClient: PublicClient, ctx: HandoffReadContext): Promise<HandoffVerification> {
  const addresses = await resolveAddresses(publicClient, ctx);
  const reader: WiringReader = ctx.readWiring ?? ((mode, c) => defaultReadWiring(publicClient, mode, c, addresses));
  const checks = await reader("governance_managed", ctx);
  return { passed: allVerificationChecksPassed(checks), failed: checks.filter((c) => !c.passed) };
}
