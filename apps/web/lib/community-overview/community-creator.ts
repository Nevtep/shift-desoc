import { parseAbiItem, type Address } from "viem";

import type { CachedPublicClient } from "../../hooks/useCachedPublicClient";
import { ZERO_ADDRESS } from "./constants";

const COMMUNITY_REGISTERED_EVENT = parseAbiItem(
  "event CommunityRegistered(uint256 indexed communityId, string name, address indexed creator, uint256 parentCommunityId)"
);

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

/**
 * The community creator (the staging admin that ran the deploy) from the chain-only
 * CommunityRegistered event. Null when the registry is unknown, the lookup fails, no event
 * or conflicting events are found, or the creator is malformed or zero, so callers stay "unknown".
 */
export async function readCommunityCreator(
  client: Pick<CachedPublicClient, "getLogs">,
  communityRegistry: Address | null,
  communityId: number
): Promise<Address | null> {
  if (!communityRegistry) return null;
  try {
    const logs = await client.getLogs<{ args?: { creator?: unknown } }>({
      address: communityRegistry,
      event: COMMUNITY_REGISTERED_EVENT,
      args: { communityId: BigInt(communityId) },
      fromBlock: 0n
    });
    const creators = new Set<string>();
    for (const entry of logs) {
      const creator = entry.args?.creator;
      if (typeof creator !== "string" || !ADDRESS_PATTERN.test(creator) || creator.toLowerCase() === ZERO_ADDRESS) return null;
      creators.add(creator.toLowerCase());
    }
    return creators.size === 1 ? (logs[0]!.args!.creator as Address) : null;
  } catch {
    return null;
  }
}
