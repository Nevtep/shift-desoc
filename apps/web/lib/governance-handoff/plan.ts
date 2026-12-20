import type { Abi } from "viem";

import { accessRoleId } from "../deploy/access-matrix";
import type { AuthorityPower } from "../deploy/authority-holders";
import {
  COMMUNITY_REGISTRY_ABI,
  MEMBERSHIP_TOKEN_ABI,
  SHIFT_ACCESS_MANAGER_ABI,
  SHIFT_TIMELOCK_ABI,
} from "../deploy/compiled-abis";
import credentialManagerArtifact from "../../abis/CredentialManager.json" assert { type: "json" };
import type { VerificationCheckResult } from "../deploy/types";

/**
 * SHI-304: the staged Admin-managed -> Governance-managed handoff as a pure plan. It mirrors
 * `handoffCommunityToGovernance` / `mintFounderTokens` in scripts/hardhat/community-deploy-lib.ts. The plan only decides
 * (preconditions, remaining steps); wiring checks come from `evaluateVerificationSnapshot(..., "admin_managed")`.
 */

/** Typed by the user before anything is sent: the handoff cannot be undone. */
export const HANDOFF_CONFIRMATION_PHRASE = "MOVE TO GOVERNANCE";

const ADMIN_ROLE_ID = 0n;
const ZERO = "0x0000000000000000000000000000000000000000";
const CREDENTIAL_MANAGER_ABI = credentialManagerArtifact.abi as Abi;

type Address = `0x${string}`;

export type HandoffAddresses = {
  accessManager: Address;
  membershipToken: Address;
  timelock: Address;
  governor: Address;
  communityRegistry: Address;
  credentialManager?: Address;
  /** Present for Safe-treasury communities (absent in the EOA flow). */
  treasurySafe?: Address;
  treasuryGuard?: Address;
  safeHandoffHelper?: Address;
  engagements?: Address;
};

export type ArbitratorKind = "commerce" | "investment" | "workOffers";

export type HandoffChainState = {
  communityId: number;
  wallet?: Address;
  addresses: HandoffAddresses;
  walletHasAdmin: boolean;
  timelockHasAdmin: boolean;
  walletHasMinterRole: boolean;
  walletHasApproverRole: boolean;
  totalSupply: bigint;
  walletBalance: bigint;
  walletDelegate: Address;
  governorTimelockRoles: { proposer: boolean; executor: boolean; canceller: boolean };
  /** The wallet still holds the timelock DEFAULT_ADMIN_ROLE. */
  walletTimelockAdmin: boolean;
  memberCourse?: { exists: boolean; verifierIsTimelock: boolean };
  timelockIsRegistryAdmin: boolean;
  /** The wallet is a CommunityRegistry admin of this community. */
  walletIsRegistryAdmin: boolean;
  /** `communityAdminCount(communityId)`; undefined when it could not be read (blocks conservatively). */
  registryAdminCount?: bigint;
  /** Execution delay of the timelock's AccessManager ADMIN grant (must be 0: a delayed ADMIN cannot take over). */
  timelockAdminExecutionDelay: number;
  /** Safe owners are already exactly [timelock] with threshold 1. Undefined without a Safe. */
  safeHandedOff?: boolean;
  /** The community creator (original staging admin) from the indexer; undefined when it could not be identified (fail closed). */
  formerAdmin?: Address;
  /** Authority the former admin still holds (getAccess since != 0 counts pending grants). Absent when it is the connected wallet. */
  formerAdminAccess?: { admin: boolean; timelockAdmin: boolean; minter: boolean; approver: boolean };
  /**
   * The WorkOffers module: `interrupted` was deployed for this community but never registered, `absent` means the chain
   * shows none. Undefined when the registry could not be read (the wiring checks fail on that).
   */
  workOffers?: { status: "registered" | "interrupted"; address: Address } | { status: "absent" };
  /** Arbitrators that are zero or could not be read, of the modules this community has. Unset is valid, but after the handoff only a vote can set one. */
  unsetArbitrators?: readonly ArbitratorKind[];
  /** `evaluateVerificationSnapshot(snapshot, "admin_managed")`. */
  wiringChecks: VerificationCheckResult[];
};

export type HandoffPhase = "admin_managed" | "in_progress" | "governance_managed" | "unknown";

export function getHandoffPhase(state: Pick<HandoffChainState, "walletHasAdmin" | "timelockHasAdmin">): HandoffPhase {
  if (state.walletHasAdmin && state.timelockHasAdmin) return "in_progress";
  if (state.walletHasAdmin) return "admin_managed";
  if (state.timelockHasAdmin) return "governance_managed";
  return "unknown";
}

/** admin_managed checks the handoff steps flip on purpose (timelock gets ADMIN, wallet's approver role is revoked). */
const TRANSITIONAL_CHECKS: ReadonlySet<string> = new Set(["AUTHORITY_TIMELOCK_ADMIN", "ADMIN_APPROVER_ROLE"]);

export type HandoffOptions = {
  mintAmount?: bigint;
  /** The user accepted to hand over a community whose work offers could not be verified. */
  acceptNoWorkOffers?: boolean;
  /** The unset arbitrators the user accepted to hand over with: one that shows up later still warns. */
  acceptedArbitrators?: readonly ArbitratorKind[];
};

export type PreconditionId =
  | "walletConnected"
  | "walletIsAdmin"
  | "notAlreadyGoverned"
  | "cleanupOnly"
  | "formerAdminResolved"
  | "formerAdminClean"
  | "timelockAdminDelay"
  | "registryAdmins"
  | "founderPower"
  | "founderDelegated"
  | "workOffersInterrupted"
  | "workOffersUnverified"
  | `arbitratorUnset:${ArbitratorKind}`
  | `wiring:${string}`;

/** `warning` blocks until the user accepts it; `accepted` is never a pass. */
export type PreconditionStatus = "pass" | "fail" | "planned" | "warning" | "accepted";

export type Precondition = { id: PreconditionId; status: PreconditionStatus; detail?: string };

export type PreconditionResult = { items: Precondition[]; canStart: boolean };

export function isConfirmationValid(input: string): boolean {
  return input.trim() === HANDOFF_CONFIRMATION_PHRASE;
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const mintRequested = (options: HandoffOptions) => options.mintAmount !== undefined && options.mintAmount > 0n;

/**
 * The authority already moved (the wallet lost ADMIN) but leftovers remain: the timelock DEFAULT_ADMIN role or the minter role.
 * Only the wallet's own cleanup is offered; nothing needs ADMIN (a role is renounced, not revoked).
 */
export function isCleanupOnly(state: HandoffChainState): boolean {
  return (
    Boolean(state.wallet) &&
    getHandoffPhase(state) === "governance_managed" &&
    (state.walletTimelockAdmin || state.walletHasMinterRole)
  );
}

/** Authority of a former admin DIFFERENT from the connected wallet (the wallet's own is handled by its own steps). */
function otherFormerAdmin(state: HandoffChainState) {
  if (!state.formerAdmin || !state.wallet || sameAddress(state.formerAdmin, state.wallet)) return null;
  return state.formerAdminAccess ?? null;
}

function formerAdminItems(state: HandoffChainState): Precondition[] {
  const items: Precondition[] = [];
  if (!state.formerAdmin) {
    return [{ id: "formerAdminResolved", status: "fail", detail: "The community creator (former admin) could not be identified from the indexer, so its remaining authority cannot be ruled out" }];
  }
  items.push({ id: "formerAdminResolved", status: "pass" });
  const access = otherFormerAdmin(state);
  const holds = access && (access.admin || access.timelockAdmin || access.minter || access.approver);
  if (!access || !holds) return [...items, { id: "formerAdminClean", status: "pass" }];
  const accessRolesRemovable = !(access.admin || access.minter || access.approver) || state.walletHasAdmin;
  const timelockRemovable = !access.timelockAdmin || state.walletTimelockAdmin;
  return [
    ...items,
    accessRolesRemovable && timelockRemovable
      ? { id: "formerAdminClean", status: "planned" }
      : {
          id: "formerAdminClean",
          status: "fail",
          detail: `The former admin ${state.formerAdmin} still holds authority that this wallet cannot remove: run the handoff from that account`,
        },
  ];
}

export function evaluatePreconditions(state: HandoffChainState, options: HandoffOptions): PreconditionResult {
  const phase = getHandoffPhase(state);
  if (isCleanupOnly(state)) {
    // The wallet's own leftovers can always be cleaned; the former admin's are reported (and fail the final proof).
    const former = formerAdminItems(state);
    return { items: [{ id: "walletConnected", status: "pass" }, { id: "cleanupOnly", status: "pass" }, ...former], canStart: true };
  }
  const items: Precondition[] = [
    { id: "walletConnected", status: state.wallet ? "pass" : "fail" },
    { id: "walletIsAdmin", status: state.walletHasAdmin ? "pass" : "fail" },
    { id: "notAlreadyGoverned", status: phase === "governance_managed" ? "fail" : "pass" },
  ];

  items.push(...formerAdminItems(state));

  // The timelock's ADMIN must be effective immediately (execution delay 0), or revoking the wallet leaves nobody able to act.
  const delayed = state.timelockHasAdmin && state.timelockAdminExecutionDelay > 0;
  items.push({
    id: "timelockAdminDelay",
    status: delayed ? "fail" : "pass",
    ...(delayed ? { detail: `The timelock ADMIN grant has an execution delay of ${state.timelockAdminExecutionDelay}s` } : {}),
  });

  // The registry admin set must end as exactly the timelock: the wallet is removed (transfer/revoke) and nobody else may be admin.
  const adminCount = state.registryAdminCount;
  if (adminCount === undefined) {
    items.push({ id: "registryAdmins", status: "fail", detail: "The CommunityRegistry admin count could not be read" });
  } else {
    const others = adminCount - (state.walletIsRegistryAdmin ? 1n : 0n) - (state.timelockIsRegistryAdmin ? 1n : 0n);
    const unreachable = !state.walletIsRegistryAdmin && !state.timelockIsRegistryAdmin;
    items.push(
      others > 0n || unreachable
        ? {
            id: "registryAdmins",
            status: "fail",
            detail: unreachable
              ? "Neither your wallet nor the timelock is a CommunityRegistry admin"
              : `${others} other CommunityRegistry admin(s) exist: the timelock would not be the sole admin`,
          }
        : { id: "registryAdmins", status: "pass" },
    );
  }

  // Founder voting power: the script refuses while MembershipToken totalSupply is 0.
  const minting = mintRequested(options);
  if (state.totalSupply > 0n) items.push({ id: "founderPower", status: "pass" });
  else items.push({ id: "founderPower", status: minting ? "planned" : "fail" });

  // Tokens without a delegate carry no votes: the connected wallet self-delegates when it holds (or will hold) tokens.
  const holdsAfter = state.walletBalance + (state.totalSupply === 0n && minting ? options.mintAmount! : 0n);
  const undelegated = sameAddress(state.walletDelegate, ZERO);
  if (holdsAfter > 0n && undelegated) items.push({ id: "founderDelegated", status: "planned" });
  else items.push({ id: "founderDelegated", status: "pass" });

  // After the handoff only a vote could register the module, and the wiring checks skip a module the registry lacks.
  if (state.workOffers?.status === "interrupted") {
    items.push({ id: "workOffersInterrupted", status: "fail", detail: `WorkOffers ${state.workOffers.address} was deployed for this community but is not registered` });
  } else if (state.workOffers?.status === "absent") {
    items.push({ id: "workOffersUnverified", status: options.acceptNoWorkOffers ? "accepted" : "warning" });
  }

  for (const kind of state.unsetArbitrators ?? []) {
    items.push({ id: `arbitratorUnset:${kind}`, status: options.acceptedArbitrators?.includes(kind) ? "accepted" : "warning" });
  }

  // Mid-handoff only the checks that the handoff itself flips can no longer pass; every other invariant is still enforced
  // before any further irreversible step (the Safe ownership is validated by the reader against the timelock owner).
  for (const check of state.wiringChecks) {
    if (check.passed) {
      if (check.warning) items.push({ id: `wiring:${check.key}`, status: "pass", detail: check.warning });
      continue;
    }
    if (phase === "in_progress" && TRANSITIONAL_CHECKS.has(check.key)) continue;
    items.push({ id: `wiring:${check.key}`, status: "fail", detail: check.failureReason ?? check.label });
  }

  return { items, canStart: items.every((item) => item.status !== "fail" && item.status !== "warning") };
}

export type HandoffStepId =
  | "grantMinterRole"
  | "mintFounder"
  | "revokeMinterRole"
  | "delegateSelf"
  | "timelockGrantProposer"
  | "timelockGrantExecutor"
  | "timelockGrantCanceller"
  | "safeHandoff"
  | "courseVerifierToTimelock"
  | "registryAdminToTimelock"
  | "revokeRegistryAdminWallet"
  | "grantAdminToTimelock"
  | "revokeApproverRole"
  | "revokeFormerAdminRole"
  | "revokeFormerMinterRole"
  | "revokeFormerApproverRole"
  | "revokeFormerTimelockAdmin"
  | "revokeWalletAdmin"
  | "renounceTimelockAdmin";

export type HandoffCall = { address: Address; abi: Abi; functionName: string; args: readonly unknown[] };

export type HandoffStep = {
  id: HandoffStepId;
  /** `safe`: the Safe handoff is run through `completeTreasuryHandoff` (owner exec), not one plain call. */
  kind: "call" | "safe";
  call?: HandoffCall;
  /** A fresh read that must hold before the call is sent (never trust only an earlier receipt). */
  precheck?: HandoffCall;
  /** Further fresh reads that must all be truthy before the call is sent (role names are resolved on the target). */
  prechecks?: HandoffCall[];
  /**
   * The step cannot be undone by the wallet: the grants made since the page was read are checked right before it. These
   * powers of the former admin are still there because a later step removes them.
   */
  guard?: { addresses: HandoffAddresses; formerAdmin?: { account: Address; powers: readonly AuthorityPower[] } };
  /** `safe` steps: the Safe, the pinned handoff helper and the timelock that becomes its only owner. */
  safe?: { safe: Address; helper: Address; timelock: Address };
};

export function buildHandoffSteps(state: HandoffChainState, options: HandoffOptions): HandoffStep[] {
  if (!evaluatePreconditions(state, options).canStart || !state.wallet) return [];
  const wallet = state.wallet;
  const a = state.addresses;
  const steps: HandoffStep[] = [];
  const call = (id: HandoffStepId, c: HandoffCall, extra: Pick<HandoffStep, "precheck" | "guard"> = {}): void =>
    void steps.push({ id, kind: "call", call: c, ...extra });
  const minterRole = accessRoleId("MEMBERSHIP_TOKEN_MINTER_ROLE");
  const renounceMinter = () =>
    call("revokeMinterRole", { address: a.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "renounceRole", args: [minterRole, wallet] });
  // The last repair authority is only given up once the Governor can propose, execute and cancel through the timelock.
  const renounceTimelockAdmin = () =>
    steps.push({
      id: "renounceTimelockAdmin",
      kind: "call",
      guard: { addresses: a },
      call: { address: a.timelock, abi: SHIFT_TIMELOCK_ABI, functionName: "renounceRole", args: ["DEFAULT_ADMIN_ROLE", wallet] },
      prechecks: (["PROPOSER_ROLE", "EXECUTOR_ROLE", "CANCELLER_ROLE"] as const).map((role) => ({
        address: a.timelock,
        abi: SHIFT_TIMELOCK_ABI,
        functionName: "hasRole",
        args: [role, a.governor],
      })),
    });
  const former = otherFormerAdmin(state);
  const guard = (...powers: AuthorityPower[]): HandoffStep["guard"] => ({
    addresses: a,
    ...(former && powers.length > 0 ? { formerAdmin: { account: state.formerAdmin!, powers } } : {}),
  });
  const formerTimelockAdmin: AuthorityPower[] = former?.timelockAdmin ? ["DEFAULT_ADMIN_ROLE"] : [];
  const formerPowers: AuthorityPower[] = [...(former?.admin ? (["ADMIN_ROLE"] as const) : []), ...formerTimelockAdmin];
  const revokeFormerTimelockAdmin = () =>
    call("revokeFormerTimelockAdmin", { address: a.timelock, abi: SHIFT_TIMELOCK_ABI, functionName: "revokeRole", args: ["DEFAULT_ADMIN_ROLE", state.formerAdmin!] });
  const grantGovernorRoles = () => {
    const timelockRoles = [
      ["timelockGrantProposer", "PROPOSER_ROLE", state.governorTimelockRoles.proposer],
      ["timelockGrantExecutor", "EXECUTOR_ROLE", state.governorTimelockRoles.executor],
      ["timelockGrantCanceller", "CANCELLER_ROLE", state.governorTimelockRoles.canceller],
    ] as const;
    for (const [id, roleName, held] of timelockRoles) {
      if (!held) call(id, { address: a.timelock, abi: SHIFT_TIMELOCK_ABI, functionName: "grantRole", args: [roleName, a.governor] });
    }
  };

  if (isCleanupOnly(state)) {
    if (state.walletHasMinterRole) renounceMinter();
    if (state.walletTimelockAdmin) {
      grantGovernorRoles(); // the wallet still holds the timelock DEFAULT_ADMIN, which is what authorizes these grants
      if (otherFormerAdmin(state)?.timelockAdmin) revokeFormerTimelockAdmin();
      renounceTimelockAdmin();
    }
    return steps;
  }

  const minting = state.totalSupply === 0n && mintRequested(options);
  if (minting) {
    if (!state.walletHasMinterRole) {
      call("grantMinterRole", { address: a.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "grantRole", args: [minterRole, wallet, 0] });
    }
    call("mintFounder", { address: a.membershipToken, abi: MEMBERSHIP_TOKEN_ABI, functionName: "mint", args: [wallet, options.mintAmount!, "Founder bootstrap"] });
  }
  // The minter role never survives the handoff: revoked whenever the wallet holds it (granted now or in an earlier, interrupted run).
  if (minting || state.walletHasMinterRole) {
    call("revokeMinterRole", { address: a.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "revokeRole", args: [minterRole, wallet] });
  }
  const holdsAfter = state.walletBalance + (minting ? options.mintAmount! : 0n);
  if (holdsAfter > 0n && sameAddress(state.walletDelegate, ZERO)) {
    call("delegateSelf", { address: a.membershipToken, abi: MEMBERSHIP_TOKEN_ABI, functionName: "delegate", args: [wallet] });
  }

  // The Governor (not an EOA) must be able to propose, execute and cancel through the timelock.
  grantGovernorRoles();

  if (a.treasurySafe && a.treasuryGuard && a.safeHandoffHelper && state.safeHandedOff === false) {
    steps.push({ id: "safeHandoff", kind: "safe", guard: guard(...formerPowers), safe: { safe: a.treasurySafe, helper: a.safeHandoffHelper, timelock: a.timelock } });
  }

  if (a.credentialManager && state.memberCourse?.exists && !state.memberCourse.verifierIsTimelock) {
    call("courseVerifierToTimelock", { address: a.credentialManager, abi: CREDENTIAL_MANAGER_ABI, functionName: "setCourseVerifier", args: ["MEMBER_COURSE", a.timelock] });
  }
  // transferCommunityAdmin reverts ("Already admin") when the timelock is admin already: then only the wallet is removed.
  if (state.walletIsRegistryAdmin) {
    if (state.timelockIsRegistryAdmin) {
      call("revokeRegistryAdminWallet", { address: a.communityRegistry, abi: COMMUNITY_REGISTRY_ABI, functionName: "revokeCommunityAdmin", args: [BigInt(state.communityId), wallet] }, { guard: guard(...formerPowers) });
    } else {
      call("registryAdminToTimelock", { address: a.communityRegistry, abi: COMMUNITY_REGISTRY_ABI, functionName: "transferCommunityAdmin", args: [BigInt(state.communityId), a.timelock] }, { guard: guard(...formerPowers) });
    }
  }
  if (!state.timelockHasAdmin) {
    // The timelock (never the Governor) is the effective caller on privileged targets in governance-managed mode.
    call("grantAdminToTimelock", { address: a.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "grantRole", args: [ADMIN_ROLE_ID, a.timelock, 0] });
  }
  if (state.walletHasApproverRole) {
    call("revokeApproverRole", { address: a.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "revokeRole", args: [accessRoleId("CREDENTIAL_MANAGER_APPROVER_ROLE"), wallet] });
  }
  // The creator (former admin) loses every grant while this wallet still holds the authority to remove it.
  if (former && state.walletHasAdmin) {
    const creator = state.formerAdmin!;
    if (former.minter) call("revokeFormerMinterRole", { address: a.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "revokeRole", args: [minterRole, creator] });
    if (former.approver) call("revokeFormerApproverRole", { address: a.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "revokeRole", args: [accessRoleId("CREDENTIAL_MANAGER_APPROVER_ROLE"), creator] });
    if (former.admin) call("revokeFormerAdminRole", { address: a.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "revokeRole", args: [ADMIN_ROLE_ID, creator] });
  }
  if (state.walletHasAdmin) {
    call(
      "revokeWalletAdmin",
      { address: a.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "revokeRole", args: [ADMIN_ROLE_ID, wallet] },
      {
        precheck: { address: a.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "hasRole", args: [ADMIN_ROLE_ID, a.timelock] },
        guard: guard(...formerTimelockAdmin),
      },
    );
  }
  if (state.walletTimelockAdmin) {
    if (former?.timelockAdmin) revokeFormerTimelockAdmin();
    renounceTimelockAdmin();
  }
  return steps;
}
