import { toFunctionSelector, type Address, type PublicClient } from "viem";

import { ACCESS_MATRIX, MODULE_ROLE_HOLDERS, accessMatrixRows, accessRoleId } from "./access-matrix";
import { SHIFT_ACCESS_MANAGER_ABI } from "./compiled-abis";
import { readMany, readProblem, steadyClient } from "./steady-client";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const isSet = (value: unknown): value is Address =>
  typeof value === "string" && /^0x[a-fA-F0-9]{40}$/.test(value) && value.toLowerCase() !== ZERO_ADDRESS;

/**
 * What differs from the access matrix in the AccessManager of a community: the role of every restricted function of the
 * modules it has, closed modules, roles that a role other than ADMIN_ROLE could give away, and modules without the role
 * they need (or that only act after a delay). A value that cannot be read is a problem.
 */
export async function readAccessWiringProblems(
  source: Pick<PublicClient, "readContract" | "getBytecode">,
  o: { accessManager: Address; targets: Readonly<Record<string, unknown>> },
): Promise<string[]> {
  const client = steadyClient(source);
  const rows = accessMatrixRows().filter((row) => isSet(o.targets[row.targetKey]));

  const checks: Array<{ what: string; functionName: string; args: readonly unknown[]; judge: (value: unknown) => string | undefined }> = [
    ...rows.map((row) => ({
      what: `${row.targetKey}.${row.signature}`,
      functionName: "getTargetFunctionRole",
      args: [o.targets[row.targetKey], toFunctionSelector(row.signature)],
      judge: (value: unknown) => {
        const expected = row.role === "ADMIN" ? 0n : accessRoleId(row.role);
        const actual = BigInt(value as bigint);
        return actual === expected ? undefined : `${row.targetKey}.${row.signature} is bound to role ${actual}, expected ${expected}`;
      },
    })),
    ...Object.entries(o.targets)
      .filter(([, address]) => isSet(address))
      .map(([key, address]) => ({
        what: `whether ${key} is closed`,
        functionName: "isTargetClosed",
        args: [address],
        judge: (value: unknown) => (value === false ? undefined : `${key} is closed in the AccessManager`),
      })),
    ...Object.entries(ACCESS_MATRIX.roles).map(([name, id]) => ({
      what: `the admin of role ${id}`,
      functionName: "getRoleAdmin",
      args: [BigInt(id)],
      judge: (value: unknown) =>
        BigInt(value as bigint) === 0n ? undefined : `role ${id} (${name}) is administered by role ${value}, not by ADMIN_ROLE`,
    })),
    ...MODULE_ROLE_HOLDERS.filter(({ holder }) => isSet(o.targets[holder])).map(({ role, holder, who }) => ({
      what: `${role} of ${who}`,
      functionName: "hasRole",
      args: [accessRoleId(role), o.targets[holder]],
      judge: (value: unknown) => {
        const [held, delay] = value as readonly [boolean, number];
        if (held !== true) return `${who} does not hold ${role}`;
        return Number(delay) === 0 ? undefined : `${who} holds ${role} with an execution delay of ${delay} seconds`;
      },
    })),
  ];

  const [codes, values] = await Promise.all([
    // The AccessManager answers ADMIN_ROLE for any address, so an address without code would look wired.
    Promise.all(
      [...new Set(rows.map((row) => row.targetKey))].map(async (key) => {
        const address = o.targets[key] as Address;
        try {
          const code = await client.getBytecode({ address });
          return !code || code === "0x" ? `${key} (${address}) has no contract code` : undefined;
        } catch (error) {
          return readProblem(`the code of ${key}`, error);
        }
      }),
    ),
    readMany(
      client,
      checks.map(({ functionName, args }) => ({ address: o.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName, args })),
    ),
  ]);
  const problems = checks.map(({ what, judge }, index) => {
    const result = values[index];
    if (result.status === "rejected") return readProblem(what, result.reason);
    try {
      return judge(result.value);
    } catch (error) {
      return readProblem(what, error);
    }
  });
  return [...codes, ...problems].filter((problem): problem is string => Boolean(problem));
}
