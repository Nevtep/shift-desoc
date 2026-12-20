// Reads the access wiring of a community from the chain. Used by the role wiring, the governance handoff and VERIFY.
import hre from "hardhat";
import matrix from "../../apps/web/lib/deploy/access-matrix.json";
import { accessRoleId } from "./access-matrix";
import type { CommunityStackAddresses } from "./community-deploy-lib";

const { ethers } = hre;

const READS_AT_ONCE = 10;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isSet = (value: unknown): value is string =>
  typeof value === "string" && ethers.isAddress(value) && value !== ethers.ZeroAddress;

async function collectProblems(checks: Array<() => Promise<string | undefined>>): Promise<string[]> {
  const problems: string[] = [];
  for (let start = 0; start < checks.length; start += READS_AT_ONCE) {
    const found = await Promise.all(checks.slice(start, start + READS_AT_ONCE).map((check) => check()));
    problems.push(...found.filter((problem): problem is string => Boolean(problem)));
  }
  return problems;
}

function throwProblems(title: string, problems: string[]): void {
  if (problems.length === 0) return;
  const more = problems.length > 5 ? ` (+${problems.length - 5} more)` : "";
  throw new Error(`${title}: ${problems.slice(0, 5).join("; ")}${more}`);
}

type Holder = { role: string; holder: keyof CommunityStackAddresses; who: string };
const holders = (role: string, ...accounts: Array<[keyof CommunityStackAddresses, string]>): Holder[] =>
  accounts.map(([holder, who]) => ({ role, holder, who }));

/**
 * The module that holds each role of the matrix. Not here: the optional modules (roles 16, 23 and 24), the treasury
 * guardians and role 12, which no module holds.
 */
export const MODULE_ROLE_HOLDERS: Holder[] = [
  ...holders("VERIFIER_MANAGER_CALLER_ROLE", ["engagements", "Engagements"]),
  ...holders("VPT_ELECTION_POWER_ROLE", ["verifierElection", "VerifierElection"]),
  ...holders("COHORT_REVENUE_ROUTER_ROLE", ["revenueRouter", "RevenueRouter"]),
  ...holders("COHORT_INVESTMENT_RECORDER_ROLE", ["investmentCohortManager", "InvestmentCohortManager"]),
  ...holders("REVENUE_ROUTER_POSITION_MANAGER_ROLE", ["positionManager", "PositionManager"]),
  ...holders("REVENUE_ROUTER_DISTRIBUTOR_ROLE", ["marketplace", "Marketplace"]),
  ...holders("MEMBERSHIP_TOKEN_MINTER_ROLE", ["engagements", "Engagements"], ["positionManager", "PositionManager"]),
  ...holders(
    "VALUABLE_ACTION_SBT_MANAGER_ROLE",
    ["valuableActionRegistry", "ValuableActionRegistry"],
    ["positionManager", "PositionManager"],
    ["investmentCohortManager", "InvestmentCohortManager"],
    ["credentialManager", "CredentialManager"],
  ),
  // SHI-284: verified engagements mint their SBT through ValuableActionRegistry.issueVerifiedEngagement
  ...holders(
    "VALUABLE_ACTION_REGISTRY_ISSUER_ROLE",
    ["engagements", "Engagements"],
    ["positionManager", "PositionManager"],
    ["investmentCohortManager", "InvestmentCohortManager"],
    ["credentialManager", "CredentialManager"],
  ),
  ...holders("VALUABLE_ACTION_REGISTRY_MODERATOR_ROLE", ["timelock", "Timelock"]),
  // The disputes module holds an order and closes it; the Marketplace is its only entry point for both
  ...holders("COMMERCE_DISPUTES_HOLDER_ROLE", ["commerceDisputes", "CommerceDisputes"]),
  ...holders("COMMERCE_DISPUTES_RESOLVER_ROLE", ["commerceDisputes", "CommerceDisputes"]),
  // The checkout takes and restores store units; sanctions suspend positions in the router
  ...holders("STORE_CHECKOUT_CALLER_ROLE", ["marketplace", "Marketplace"]),
  ...holders("REVENUE_ROUTER_SANCTIONS_ROLE", ["positionSanctions", "PositionSanctions"]),
  ...holders("HOUSING_MARKETPLACE_CALLER_ROLE", ["marketplace", "Marketplace"]),
  // SHI-333: the Marketplace opens the investor objection window when it proposes a new currency
  ...holders("INVESTOR_APPROVAL_OBJECTION_ROLE", ["marketplace", "Marketplace"]),
];

/**
 * Grants a role to a module that must use it at once. Lowering an execution delay only takes effect days later, so a
 * grant that is delayed or still waiting is replaced with a new one.
 */
export async function grantWithoutDelay(accessManager: any, role: bigint, account: string, txOverrides: object): Promise<void> {
  const [held, delay] = await accessManager.hasRole(role, account);
  if (held && delay === 0n) return;
  const grantDelay = await accessManager.getRoleGrantDelay(role);
  if (grantDelay !== 0n) {
    // Replacing the grant would leave the module without the role for that long
    throw new Error(
      `Role ${role} has a grant delay of ${grantDelay} seconds, so ${account} cannot receive it at once. Set it to 0 with ` +
        "AccessManager.setGrantDelay, wait until that takes effect (5 days) and run this again.",
    );
  }
  if ((await accessManager.getAccess(role, account))[0] !== 0n) {
    await (await accessManager.revokeRole(role, account, txOverrides)).wait();
  }
  await (await accessManager.grantRole(role, account, 0, txOverrides)).wait();
}

export async function roleProblem(accessManager: any, role: bigint, name: string, account: string, who: string) {
  const [held, delay] = await accessManager.hasRole(role, account);
  if (!held) return `${who} missing ${name}`;
  return delay === 0n ? undefined : `${who} holds ${name} with an execution delay of ${delay} seconds`;
}

export async function assertHoldsRole(accessManager: any, role: bigint, name: string, account: string, who: string): Promise<void> {
  const problem = await roleProblem(accessManager, role, name, account, who);
  if (problem) throw new Error(problem);
}

/** Registry names that differ from the ones of the deployment record. */
const RECORD_KEY: Record<string, string> = { engagementsManager: "engagements" };
/** The scripts record this one but never registered it. */
const NEVER_REGISTERED = new Set(["countingMultiChoice"]);

/** Every fixed module of the record is the one the registry lists, and is a contract. */
export async function assertRecordMatchesRegistry(communityId: number, addresses: CommunityStackAddresses): Promise<void> {
  const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
  const modules = (await registry.getCommunityModules(communityId)).toObject() as Record<string, string>;
  const record = addresses as unknown as Record<string, string | undefined>;
  const problems = await collectProblems(
    Object.entries(modules)
      .filter(([name]) => name !== "treasuryVault") // a wallet in the legacy flow; the Safe has its own checks
      .map(([name, registered]) => async () => {
        const key = RECORD_KEY[name] ?? name;
        const recorded = record[key];
        if (registered === ethers.ZeroAddress && (!isSet(recorded) || NEVER_REGISTERED.has(key))) return undefined;
        if (!isSet(recorded) || !same(recorded, registered)) {
          return `${key} (${recorded || "not recorded"}) is not the one in the CommunityRegistry (${registered})`;
        }
        return (await ethers.provider.getCode(recorded)) === "0x" ? `${key} (${recorded}) has no contract code` : undefined;
      }),
  );
  throwProblems("CommunityRegistry module wiring mismatch", problems);
}

/**
 * Every row of the access matrix for the deployed modules, every module that should hold a role, the admin of every role
 * and that no module is closed. `allowMissing` accepts modules the record does not have and functions that the deployed
 * code of an older community does not have.
 */
export async function assertAccessWiring(addresses: CommunityStackAddresses, allowMissing: boolean): Promise<void> {
  const accessManager: any = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
  const adminRole: bigint = await accessManager.ADMIN_ROLE();
  const record = addresses as unknown as Record<string, unknown>;

  const bindings = matrix.entries.flatMap((entry) =>
    entry.signatures.map((signature) => async () => {
      const target = record[entry.target];
      if (!isSet(target)) {
        const optional = allowMissing || (entry.target === "treasuryGuard" && !addresses.treasurySafe);
        return optional ? undefined : `${entry.target} is not in the deployment record`;
      }
      const expected = entry.role === matrix.adminRole ? adminRole : accessRoleId(entry.role);
      const selector = ethers.id(signature).slice(0, 10);
      const actual: bigint = await accessManager.getTargetFunctionRole(target, selector);
      if (actual === expected) return undefined;
      if (allowMissing && actual === adminRole && !(await hasFunction(target, selector))) return undefined;
      return `${entry.target}.${signature} is bound to role ${actual}, expected ${expected}`;
    }),
  );
  const closed = Object.entries(record).flatMap(([key, target]) =>
    isSet(target)
      ? [async () => ((await accessManager.isTargetClosed(target)) ? `${key} is closed in the AccessManager` : undefined)]
      : [],
  );
  const admins = Object.entries(matrix.roles).map(([name, id]) => async () => {
    const admin: bigint = await accessManager.getRoleAdmin(id);
    return admin === adminRole ? undefined : `role ${id} (${name}) is administered by role ${admin}, not by ADMIN_ROLE`;
  });
  const held = MODULE_ROLE_HOLDERS.map(({ role, holder, who }) => () =>
    roleProblem(accessManager, accessRoleId(role), role, String(record[holder]), who),
  );
  throwProblems("Access wiring", await collectProblems([...bindings, ...closed, ...admins, ...held]));
}

async function hasFunction(target: string, selector: string): Promise<boolean> {
  // The compiler drops the leading zeros of a selector
  return (await ethers.provider.getCode(target)).toLowerCase().includes(selector.slice(2).replace(/^(00)+/, ""));
}

const GOVERNOR_TIMELOCK_ROLES = ["PROPOSER_ROLE", "EXECUTOR_ROLE", "CANCELLER_ROLE"] as const;
export type TimelockRole = (typeof GOVERNOR_TIMELOCK_ROLES)[number] | "DEFAULT_ADMIN_ROLE";

/** The Governor proposes, executes and cancels; nobody could give it those roles once the deployer left the timelock. */
export async function assertGovernorInTimelock(addresses: CommunityStackAddresses): Promise<void> {
  const timelock: any = await ethers.getContractAt("ShiftTimelockController", addresses.timelock);
  for (const name of GOVERNOR_TIMELOCK_ROLES) {
    if (!(await timelock.hasRole(await timelock[name](), addresses.governor))) {
      throw new Error(`The Governor is missing ${name} on the timelock`);
    }
  }
}

export async function wireGovernorInTimelock(addresses: CommunityStackAddresses, signer: any, txOverrides: object): Promise<void> {
  const timelock: any = await ethers.getContractAt("ShiftTimelockController", addresses.timelock, signer);
  for (const name of GOVERNOR_TIMELOCK_ROLES) {
    const role = await timelock[name]();
    if (!(await timelock.hasRole(role, addresses.governor))) {
      await (await timelock.grantRole(role, addresses.governor, txOverrides)).wait();
    }
  }
}

/** The design gives the deployer only DEFAULT_ADMIN_ROLE, and only while the community is admin-managed. */
export async function timelockRolesToDrop(
  addresses: CommunityStackAddresses,
  deployer: string,
  adminManaged: boolean,
): Promise<TimelockRole[]> {
  const timelock: any = await ethers.getContractAt("ShiftTimelockController", addresses.timelock);
  const held: TimelockRole[] = [];
  for (const name of [...GOVERNOR_TIMELOCK_ROLES, ...(adminManaged ? [] : (["DEFAULT_ADMIN_ROLE"] as const))]) {
    if (await timelock.hasRole(await timelock[name](), deployer)) held.push(name);
  }
  return held;
}

/** Renounces whatever `timelockRolesToDrop` finds; safe to repeat. */
export async function dropTimelockRoles(
  addresses: CommunityStackAddresses,
  signer: any,
  adminManaged: boolean,
  txOverrides: object,
): Promise<void> {
  const deployer = await signer.getAddress();
  const names = await timelockRolesToDrop(addresses, deployer, adminManaged);
  if (names.includes("DEFAULT_ADMIN_ROLE")) await assertGovernorInTimelock(addresses);
  const timelock: any = await ethers.getContractAt("ShiftTimelockController", addresses.timelock, signer);
  for (const name of names) await (await timelock.renounceRole(await timelock[name](), deployer, txOverrides)).wait();
}
