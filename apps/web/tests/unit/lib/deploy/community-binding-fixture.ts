import { toFunctionSelector } from "viem";
import { vi } from "vitest";

import { MODULE_ROLE_HOLDERS, accessMatrixRows, accessRoleId } from "../../../../lib/deploy/access-matrix";
import { juryVrfNetwork } from "../../../../lib/deploy/jury-randomness";

/**
 * What modules built for `communityId` with `registry` answer, plus the id the registry would assign next. Undefined for
 * any other function, so a test client can fall through to its own reads.
 */
export function boundTo(communityId: bigint, registry = "0x1000000000000000000000000000000000000001", nextCommunityId = communityId) {
  return (functionName: string): unknown => {
    if (functionName === "communityId") return communityId;
    if (functionName === "communityRegistry") return registry;
    if (functionName === "nextCommunityId") return nextCommunityId;
    return undefined;
  };
}

/** Hashed once: a test chain asks for every row of the matrix. */
const MATRIX = accessMatrixRows().map((row) => ({
  target: row.targetKey,
  selector: toFunctionSelector(row.signature),
  role: row.role === "ADMIN" ? 0n : accessRoleId(row.role),
}));

/**
 * SHI-348: what the AccessManager and the jury modules of a wired community answer on Base Sepolia. Undefined for any
 * other read.
 */
export function wiredJury(run: { engagements: string; juryRandomness: string }) {
  const addresses = run as Record<string, unknown>;
  return (functionName: string, args?: readonly unknown[]): unknown => {
    if (functionName === "juryRandomness") return run.juryRandomness;
    if (functionName === "wrapper") return juryVrfNetwork(84532)?.wrapper;
    if (functionName === "confirmations") return juryVrfNetwork(84532)?.confirmations;
    if (functionName === "getTargetFunctionRole") {
      return MATRIX.find((row) => row.selector === args![1] && addresses[row.target] === args![0])?.role ?? 0n;
    }
    if (functionName === "isTargetClosed") return false;
    if (functionName === "getRoleAdmin") return 0n;
    if (functionName === "getAccess" && [15n, 23n, 24n].includes(args?.[0] as bigint)) {
      return [args![1] === (args![0] === 24n ? run.juryRandomness : run.engagements) ? 1 : 0, 0, 0, 0];
    }
    if (functionName === "getAccess" && args?.[0] === 0n) return [0, 0, 0, 0]; // nobody else is ADMIN
    if (functionName === "hasRole" && PAIRS.some((pair) => pair.role === args?.[0] && addresses[pair.holder] === args?.[1])) return [true, 0];
    return undefined;
  };
}

/** SHI-348: RoleGranted events as both contracts emit them: their first grants, and every role to these accounts. */
export const grantLogs = (accounts: readonly string[], timelock: string) =>
  [
    { roleId: 0n, account: accounts[0] },
    { role: `0x${"0".repeat(64)}`, account: timelock },
    ...accounts.flatMap((account) => [
      ...[0n, 15n, 23n, 24n].map((roleId) => ({ roleId, account })),
      ...[0, 1, 2, 3].map((id) => ({ role: `0x${String(id).repeat(64)}`, account })),
    ]),
  ].map((args, logIndex) => ({ args, blockNumber: 1n, logIndex, transactionHash: `0x${"c".repeat(64)}` }));

/** SHI-348: each role a module must hold, and what the chain answers when that grant is missing or acts with a delay. */
export const PAIRS = MODULE_ROLE_HOLDERS.map(({ role, holder, who }) => ({ name: role, role: accessRoleId(role), holder, who }));
export const BROKEN_PAIRS = PAIRS.flatMap((pair) => [
  { ...pair, how: "is missing", answer: [false, 0], message: `${pair.who} does not hold ${pair.name}` },
  { ...pair, how: "has an execution delay", answer: [true, 60], message: `${pair.who} holds ${pair.name} with an execution delay of 60 seconds` },
]);

/** Runs a step that waits some seconds to confirm what it changed, without the wait. */
export async function withoutWaiting<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    let settled = false;
    const done = run().finally(() => (settled = true));
    done.catch(() => undefined); // it is thrown below
    while (!settled) await vi.advanceTimersByTimeAsync(1_000);
    return await done;
  } finally {
    vi.useRealTimers();
  }
}
