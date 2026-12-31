import { zeroHash, type Address, type PublicClient } from "viem";

import { SHIFT_ACCESS_MANAGER_ABI, SHIFT_TIMELOCK_ABI } from "./compiled-abis";
import type { RoleGrants } from "./role-history";
import { readMany, readProblem, steadyClient } from "./steady-client";

const ADMIN_ROLE_ID = 0n;
const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();

export type AuthorityPower = "ADMIN_ROLE" | "DEFAULT_ADMIN_ROLE" | "PROPOSER_ROLE" | "CANCELLER_ROLE";
export type OtherAuthorityHolders = {
  problems: string[];
  /** Why some grants could not be read, so only these and the known accounts were checked. */
  historyGap?: string;
};

/**
 * SHI-348: the wallets that could still act for the timelock, or change who does, after a governance handoff. Correct
 * holders: the timelock itself (ADMIN_ROLE of the AccessManager and its own DEFAULT_ADMIN_ROLE) and the Governor
 * (PROPOSER_ROLE and CANCELLER_ROLE).
 */
export async function readOtherAuthorityHolders(
  source: PublicClient,
  o: {
    accessManager: Address;
    timelock: Address;
    governor: Address;
    grants: RoleGrants;
    /** The powers to look for. All of them when it is not given. */
    powers?: readonly AuthorityPower[];
    /** Who would revoke what is found. When it no longer can, the problem asks for a proposal instead of its command. */
    wallet: string;
    /** Accounts whose powers another check or step covers. Without `powers`, all of them. */
    apart: ReadonlyArray<{ account?: string; powers?: readonly AuthorityPower[] }>;
    /** Accounts to check when the node does not serve every grant. */
    known: readonly (string | undefined)[];
  },
): Promise<OtherAuthorityHolders> {
  const client = steadyClient(source);
  const timelockRead = (functionName: string, args?: readonly unknown[]) =>
    ({ address: o.timelock, abi: SHIFT_TIMELOCK_ABI, functionName, ...(args ? { args } : {}) }) as const;

  const names = ["DEFAULT_ADMIN_ROLE", "PROPOSER_ROLE", "CANCELLER_ROLE"] as const;
  const ids = await readMany(client, names.map((name) => timelockRead(name)));
  const unreadRole = ids.findIndex((id) => id.status === "rejected");
  if (unreadRole >= 0) {
    const problem = readProblem(`${names[unreadRole]} of the timelock`, (ids[unreadRole] as PromiseRejectedResult).reason);
    return { problems: [problem] };
  }
  const powers = [
    { name: "ADMIN_ROLE" as AuthorityPower, id: ADMIN_ROLE_ID as bigint | string, holder: o.timelock },
    ...names.map((name, index) => ({
      name: name as AuthorityPower,
      id: (ids[index] as PromiseFulfilledResult<string>).value,
      holder: name === "DEFAULT_ADMIN_ROLE" ? o.timelock : o.governor,
    })),
  ].filter(({ name }) => !o.powers || o.powers.includes(name));

  const accounts = new Map(
    [...powers.flatMap(({ id }) => o.grants.accounts(id)), ...(o.grants.gap ? o.known : [])]
      .filter((account): account is string => /^0x[a-fA-F0-9]{40}$/.test(account ?? "") && !/^0x0{40}$/.test(account!))
      .map((account) => [account.toLowerCase(), account]),
  );
  const isApart = (account: string, power: AuthorityPower) =>
    o.apart.some((entry) => same(entry.account, account) && (!entry.powers || entry.powers.includes(power)));
  const checks = [...accounts.values()].flatMap((account) =>
    powers.filter(({ name, holder }) => !same(account, holder) && !isApart(account, name)).map(({ name, id }) => ({ account, name, id })),
  );
  const held = await readMany(
    client,
    checks.map(({ name, id, account }) =>
      name === "ADMIN_ROLE"
        ? { address: o.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "getAccess", args: [id, account] }
        : timelockRead("hasRole", [id, account]),
    ),
  );
  const admins = await readMany(client, [
    { address: o.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "hasRole", args: [ADMIN_ROLE_ID, o.wallet] },
    timelockRead("hasRole", [zeroHash, o.wallet]),
    timelockRead("hasRole", [zeroHash, o.accessManager]),
  ]);
  /** Without an answer, the command: it fails with its own reason if the wallet cannot run it. */
  const canRevoke = (name: AuthorityPower) => {
    const result = admins[name === "ADMIN_ROLE" ? 0 : 1];
    return result.status === "rejected" || [result.value].flat()[0] !== false;
  };
  // SHI-443: while a community is being created, the AccessManager administers its timelock
  const throughAccessManager = !canRevoke("DEFAULT_ADMIN_ROLE") && admins[2].status === "fulfilled" && admins[2].value === true && canRevoke("ADMIN_ROLE");
  const problems = checks.flatMap(({ account, name, id }, index) => {
    const result = held[index];
    if (result.status === "rejected") return [readProblem(`${name} of ${account}`, result.reason)];
    // A grant that is not active yet counts too
    const holds = name === "ADMIN_ROLE" ? BigInt((result.value as readonly [bigint | number])[0]) !== 0n : result.value === true;
    if (!holds) return [];
    const [target, type] = name === "ADMIN_ROLE" ? [o.accessManager, "uint64"] : [o.timelock, "bytes32"];
    if (name !== "ADMIN_ROLE" && throughAccessManager) {
      const revoke = `$(cast calldata "revokeRole(bytes32,address)" ${id} ${account})`;
      return [`${account} holds ${name}. Revoke it with: cast send ${o.accessManager} "execute(address,bytes)" ${o.timelock} ${revoke}`];
    }
    return [
      canRevoke(name)
        ? `${account} holds ${name}. Revoke it with: cast send ${target} "revokeRole(${type},address)" ${id} ${account}`
        : `${account} holds ${name}. Your wallet can no longer revoke it: a proposal must call revokeRole(${id}, ${account}) on ${target}`,
    ];
  });
  return { problems, ...(o.grants.gap ? { historyGap: o.grants.gap } : {}) };
}
