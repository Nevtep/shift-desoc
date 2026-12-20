import type { Address, PublicClient } from "viem";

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
  const problems = checks.flatMap(({ account, name, id }, index) => {
    const result = held[index];
    if (result.status === "rejected") return [readProblem(`${name} of ${account}`, result.reason)];
    // A grant that is not active yet counts too
    const holds = name === "ADMIN_ROLE" ? BigInt((result.value as readonly [bigint | number])[0]) !== 0n : result.value === true;
    const revoke = name === "ADMIN_ROLE" ? `${o.accessManager} "revokeRole(uint64,address)"` : `${o.timelock} "revokeRole(bytes32,address)"`;
    return holds ? [`${account} holds ${name}. Revoke it with: cast send ${revoke} ${id} ${account}`] : [];
  });
  return { problems, ...(o.grants.gap ? { historyGap: o.grants.gap } : {}) };
}
