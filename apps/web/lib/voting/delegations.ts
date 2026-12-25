export type DelegationLag = "in_sync" | "lagging" | "not_indexed";

/**
 * Compare the on-chain delegatee (source of truth) with the indexer's projection.
 * `chain` null means it was not read, so there is nothing to contradict.
 */
export function delegationLag(chain: string | null, indexed: string | null): DelegationLag {
  if (chain === null) return "in_sync";
  if (indexed === null) return "not_indexed";
  return chain.toLowerCase() === indexed.toLowerCase() ? "in_sync" : "lagging";
}
