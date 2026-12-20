import { toFunctionSelector, type Address, type PublicClient } from "viem";

import { ACCESS_MATRIX, accessMatrixRows, accessRoleId } from "./access-matrix";
import { SHIFT_ACCESS_MANAGER_ABI } from "./compiled-abis";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const isSet = (value: unknown): value is Address =>
  typeof value === "string" && /^0x[a-fA-F0-9]{40}$/.test(value) && value.toLowerCase() !== ZERO_ADDRESS;

/**
 * What differs from the access matrix in the AccessManager of a community: the role of every restricted function of the
 * modules it has, closed modules, and roles that a role other than ADMIN_ROLE could give away. Who holds each role is
 * checked apart. A value that cannot be read is a problem.
 */
export async function readAccessWiringProblems(
  client: Pick<PublicClient, "readContract" | "getBytecode">,
  o: { accessManager: Address; targets: Readonly<Record<string, unknown>> },
): Promise<string[]> {
  const read = (functionName: string, args: readonly unknown[]) =>
    client.readContract({ address: o.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName, args });
  const check = async (what: string, run: () => Promise<string | undefined>) => {
    try {
      return await run();
    } catch {
      return `${what} could not be read`;
    }
  };
  const rows = accessMatrixRows().filter((row) => isSet(o.targets[row.targetKey]));

  const problems = await Promise.all([
    // The AccessManager answers ADMIN_ROLE for any address, so an address without code would look wired.
    ...[...new Set(rows.map((row) => row.targetKey))].map((key) =>
      check(`the code of ${key}`, async () => {
        const address = o.targets[key] as Address;
        const code = await client.getBytecode({ address });
        return !code || code === "0x" ? `${key} (${address}) has no contract code` : undefined;
      }),
    ),
    ...rows.map((row) =>
      check(`${row.targetKey}.${row.signature}`, async () => {
        const expected = row.role === "ADMIN" ? 0n : accessRoleId(row.role);
        const actual = BigInt((await read("getTargetFunctionRole", [o.targets[row.targetKey], toFunctionSelector(row.signature)])) as bigint);
        return actual === expected ? undefined : `${row.targetKey}.${row.signature} is bound to role ${actual}, expected ${expected}`;
      }),
    ),
    ...Object.entries(o.targets)
      .filter(([, address]) => isSet(address))
      .map(([key, address]) =>
        check(`whether ${key} is closed`, async () =>
          (await read("isTargetClosed", [address])) === false ? undefined : `${key} is closed in the AccessManager`,
        ),
      ),
    ...Object.entries(ACCESS_MATRIX.roles).map(([name, id]) =>
      check(`the admin of role ${id}`, async () => {
        const admin = BigInt((await read("getRoleAdmin", [BigInt(id)])) as bigint);
        return admin === 0n ? undefined : `role ${id} (${name}) is administered by role ${admin}, not by ADMIN_ROLE`;
      }),
    ),
  ]);
  return problems.filter((problem): problem is string => Boolean(problem));
}

/** The first problems and how many more there are. */
export function listProblems(problems: readonly string[]): string {
  return `${problems.slice(0, 5).join("; ")}${problems.length > 5 ? ` (+${problems.length - 5} more)` : ""}`;
}
