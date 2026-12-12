import type { Address } from "viem";

import { ZERO_ADDRESS } from "./constants";

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

/**
 * The community creator (the staging admin that ran the deploy) from the indexer `communities.creator`
 * projection (SHI-206): one bounded request instead of a getLogs scan from block 0, which range-limited
 * RPCs reject. Null (unknown, fail closed) when the indexer is unreachable or the creator is missing,
 * malformed or zero.
 */
export async function readCommunityCreator(
  apiBaseUrl: string | null,
  communityId: number,
  fetchImpl: typeof fetch = fetch
): Promise<Address | null> {
  if (!apiBaseUrl) return null;
  try {
    const res = await fetchImpl(`${apiBaseUrl}/communities/${communityId}`);
    if (!res.ok) return null;
    const body = (await res.json()) as { community?: { creator?: unknown } | null };
    const creator = body.community?.creator;
    if (typeof creator !== "string" || !ADDRESS_PATTERN.test(creator) || creator.toLowerCase() === ZERO_ADDRESS) return null;
    return creator as Address;
  } catch {
    return null;
  }
}
