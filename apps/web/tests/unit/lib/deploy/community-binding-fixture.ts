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
