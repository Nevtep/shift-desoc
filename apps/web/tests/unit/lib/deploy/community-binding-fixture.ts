import { toFunctionSelector } from "viem";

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

const JURY_ROLE_BY_SELECTOR: Record<string, bigint> = {
  [toFunctionSelector("request(uint256,uint256)")]: 23n,
  [toFunctionSelector("assignJury(uint256,uint256)")]: 24n,
};

/** SHI-348: what a community wired with JuryRandomness answers on Base Sepolia. Undefined for any other read. */
export function wiredJury(run: { engagements: string; juryRandomness: string }) {
  return (functionName: string, args?: readonly unknown[]): unknown => {
    if (functionName === "juryRandomness") return run.juryRandomness;
    if (functionName === "wrapper") return juryVrf.networks["84532"].wrapper;
    if (functionName === "confirmations") return juryVrf.networks["84532"].confirmations;
    const selectorRole = functionName === "getTargetFunctionRole" ? JURY_ROLE_BY_SELECTOR[args?.[1] as string] : undefined;
    if (selectorRole !== undefined) return selectorRole;
    if (functionName === "getAccess" && (args?.[0] === 23n || args?.[0] === 24n)) {
      return [args[1] === (args[0] === 23n ? run.engagements : run.juryRandomness) ? 1 : 0, 0, 0, 0];
    }
    return undefined;
  };
}
