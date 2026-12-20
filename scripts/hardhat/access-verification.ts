// Reads the access wiring of a community from the chain. Used by the role wiring, the governance handoff and VERIFY.
import hre from "hardhat";
import matrix from "../../apps/web/lib/deploy/access-matrix.json";
import { getWizardPrereqsI18n } from "../../apps/web/lib/deploy/i18n-wizard-prereqs";
import { readRoleGrants, roleHistoryProgress, type RoleGrants } from "../../apps/web/lib/deploy/role-history";
import { scriptClient } from "../../apps/web/lib/deploy/script-client";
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

/** The module that holds each role of the matrix; the same list the Manager checks. */
export const MODULE_ROLE_HOLDERS = matrix.moduleRoleHolders as Array<{ role: string; holder: keyof CommunityStackAddresses; who: string }>;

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

/** A wallet with delegated code (EIP-7702) is still a wallet. */
async function isContract(address: string): Promise<boolean> {
  const code = (await ethers.provider.getCode(address)).toLowerCase();
  return code !== "0x" && !code.startsWith("0xef0100");
}

/**
 * A treasury that is a contract must be in the record with its guard: without them the handoff would leave the Safe with
 * the deployer. A treasury that is a wallet (legacy flow) has nothing to hand over.
 */
export async function assertTreasuryRecorded(communityId: number, addresses: CommunityStackAddresses): Promise<void> {
  const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
  const treasury: string = (await registry.getCommunityModules(communityId)).treasuryVault;
  if (treasury === ethers.ZeroAddress || !(await isContract(treasury))) return;
  const adapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter);
  if (!isSet(addresses.treasurySafe) && !isSet(addresses.treasuryGuard) && (await adapter.guard()) === ethers.ZeroAddress) {
    throw new Error(
      `The treasury of the community is the contract ${treasury}, but this community was deployed without a guarded Safe (legacy flow), ` +
        "and that flow only accepts a wallet. Deploy it again with a wallet as TREASURY_VAULT.",
    );
  }
  if (!isSet(addresses.treasurySafe) || !same(addresses.treasurySafe, treasury)) {
    throw new Error(
      `The treasury of the community is the contract ${treasury}, but the deployment record has ` +
        `${addresses.treasurySafe || "no treasury Safe"}. Set treasurySafe in the record to ${treasury} and run this again.`,
    );
  }
  if (!isSet(addresses.treasuryGuard)) {
    throw new Error(
      `The deployment record has no treasuryGuard for the treasury Safe ${treasury}. Add it and run this again: ` +
        `the TreasuryAdapter uses the guard ${await adapter.guard()}.`,
    );
  }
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
      .filter(([name]) => name !== "treasuryVault") // assertTreasuryRecorded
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
  await assertTreasuryRecorded(communityId, addresses);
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

/** Renounces whatever `timelockRolesToDrop` finds; safe to repeat. `beforeLeaving` runs right before the admin role, which nobody can give back. */
export async function dropTimelockRoles(
  addresses: CommunityStackAddresses,
  signer: any,
  adminManaged: boolean,
  txOverrides: object,
  beforeLeaving: () => Promise<void> = async () => undefined,
): Promise<void> {
  const deployer = await signer.getAddress();
  const names = await timelockRolesToDrop(addresses, deployer, adminManaged);
  if (names.includes("DEFAULT_ADMIN_ROLE")) await assertGovernorInTimelock(addresses);
  const timelock: any = await ethers.getContractAt("ShiftTimelockController", addresses.timelock, signer);
  for (const name of names) {
    if (name === "DEFAULT_ADMIN_ROLE") await beforeLeaving();
    await (await timelock.renounceRole(await timelock[name](), deployer, txOverrides)).wait();
  }
}

const SHOW_PROGRESS_MS = 10_000;

let nodeClient: ReturnType<typeof scriptClient> | undefined;
/** One per run, because the reader keeps what it read through it. The chain of Hardhat itself can go back, so it gets a new one. */
function historyClient() {
  const { url } = hre.network.config as { url?: string };
  if (url) return (nodeClient ??= scriptClient(url));
  return scriptClient({ request: ({ method, params }) => hre.network.provider.send(method, params) });
}

/**
 * Every grant of the AccessManager and the timelock, with the same reader as the Manager. `gap` says why some could not
 * be read. `startBlock` is the one in the record of the deploy: records written before SHI-349 have the block where the
 * deploy ended, so it only counts when the AccessManager did not exist yet.
 */
export async function readGrants(addresses: CommunityStackAddresses, startBlock: number | undefined): Promise<RoleGrants> {
  const client = historyClient();
  const accessManager = addresses.accessManager as `0x${string}`;
  const createdAt = async () => {
    if (startBlock === undefined) return undefined;
    const blockNumber = BigInt(startBlock);
    // Without an answer, the reader looks for the block itself and says what the node could not tell
    const code = await client.getBytecode({ address: accessManager, blockNumber }).catch(() => "unknown");
    return !code || code === "0x" ? blockNumber : undefined;
  };
  let shown = Date.now();
  let advised = false;
  const stopShowing = roleHistoryProgress.subscribe(() => {
    const progress = roleHistoryProgress.get();
    if (!progress || (Date.now() - shown < SHOW_PROGRESS_MS && (advised || !progress.slow))) return;
    shown = Date.now();
    advised ||= progress.slow;
    console.log(getWizardPrereqsI18n("en").roleHistory(progress));
  });
  try {
    const grants = await readRoleGrants(client, { accessManager, timelock: addresses.timelock as `0x${string}`, createdAt });
    if (grants.gap) {
      console.warn(
        `The role history could not be read (${grants.gap}): only the known accounts were checked for ADMIN_ROLE and the timelock roles, and for the jury roles.`,
      );
    }
    return grants;
  } finally {
    stopShowing();
  }
}

/**
 * The wallets that could still act for the timelock or change who does: ADMIN_ROLE of the AccessManager (held only by
 * the timelock), and DEFAULT_ADMIN_ROLE, PROPOSER_ROLE and CANCELLER_ROLE of the timelock (held by itself and by the
 * Governor). `apart` is the deployer while it may still hold them. Each entry says how to revoke it: with a command of
 * `wallet`, or with a proposal when that wallet no longer can. A wallet
 * outside `known` is not found when `grants` has a gap.
 */
export async function findExtraPowers(
  addresses: CommunityStackAddresses,
  options: { grants: RoleGrants; known: string[]; wallet: string; apart?: string; timelockOnly?: boolean },
): Promise<string[]> {
  const manager: any = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
  const timelock: any = await ethers.getContractAt("ShiftTimelockController", addresses.timelock);
  const adminRole: bigint = await manager.ADMIN_ROLE();
  const powers = [
    {
      name: "ADMIN_ROLE",
      holder: addresses.timelock,
      // A grant that is not active yet counts too
      holds: async (account: string) => (await manager.getAccess(adminRole, account))[0] !== 0n,
      id: String(adminRole),
      target: addresses.accessManager,
      type: "uint64",
      revocable: (await manager.hasRole(adminRole, options.wallet))[0] as boolean,
    },
  ];
  const timelockRoles: string[] = [];
  const revocable: boolean = await timelock.hasRole(await timelock.DEFAULT_ADMIN_ROLE(), options.wallet);
  for (const [name, holder] of [
    ["DEFAULT_ADMIN_ROLE", addresses.timelock],
    ["PROPOSER_ROLE", addresses.governor],
    ["CANCELLER_ROLE", addresses.governor],
  ] as const) {
    const role: string = await timelock[name]();
    timelockRoles.push(role);
    powers.push({
      name,
      holder,
      holds: (account) => timelock.hasRole(role, account),
      id: role,
      target: addresses.timelock,
      type: "bytes32",
      revocable,
    });
  }

  const granted = [adminRole, ...timelockRoles].flatMap((role) => options.grants.accounts(role));
  const accounts = new Map([...options.known, ...granted].map((account) => [account.toLowerCase(), account]));
  return collectProblems(
    [...accounts.values()].flatMap((account) =>
      powers
        .filter(({ name, holder }) => !(options.timelockOnly && name === "ADMIN_ROLE") && !same(account, holder) && !(options.apart && same(account, options.apart)))
        .map(({ name, holds, id, target, type, revocable }) => async () => {
          if (!(await holds(account))) return undefined;
          return revocable
            ? `${account} holds ${name}. Revoke it with: cast send ${target} "revokeRole(${type},address)" ${id} ${account}`
            : `${account} holds ${name}. The deployer can no longer revoke it: a proposal must call revokeRole(${id}, ${account}) on ${target}`;
        }),
    ),
  );
}
