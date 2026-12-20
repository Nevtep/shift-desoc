import { toFunctionSelector } from "viem";

import { accessMatrixRows, accessRoleId } from "../../../../lib/deploy/access-matrix";
import juryVrf from "../../../../lib/deploy/jury-vrf.json";

/**
 * What modules built for `communityId` with `registry` answer, plus the id the registry would assign next. Undefined for
 * any other function, so a test client can fall through to its own reads.
 */
export function boundTo(communityId: bigint, registry = "0x1000000000000000000000000000000000000001", nextCommunityId = communityId) {
  return (functionName: string): unknown => {
    if (functionName === "communityId") return communityId;
    if (functionName === "boundCommunityId") return 0n;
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
    if (functionName === "wrapper") return juryVrf.networks["84532"].wrapper;
    if (functionName === "confirmations") return juryVrf.networks["84532"].confirmations;
    if (functionName === "getTargetFunctionRole") {
      return MATRIX.find((row) => row.selector === args![1] && addresses[row.target] === args![0])?.role ?? 0n;
    }
    if (functionName === "isTargetClosed") return false;
    if (functionName === "getRoleAdmin") return 0n;
    if (functionName === "getAccess" && [15n, 23n, 24n].includes(args?.[0] as bigint)) {
      return [args![1] === (args![0] === 24n ? run.juryRandomness : run.engagements) ? 1 : 0, 0, 0, 0];
    }
    return undefined;
  };
}
