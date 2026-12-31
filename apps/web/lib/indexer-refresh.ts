import type { QueryClient, QueryKey } from "@tanstack/react-query";

/** The indexer lags the chain: retry this many times, at these delays, after a confirmed write. */
const DELAYS_MS = [2_000, 6_000, 12_000, 24_000];

/** Invalidates the given query keys after a confirmed write instead of keeping shadow state. */
export function scheduleIndexerRefresh(queryClient: Pick<QueryClient, "invalidateQueries">, queryKeys: QueryKey[]) {
  for (const delay of DELAYS_MS) {
    setTimeout(() => {
      for (const queryKey of queryKeys) void queryClient.invalidateQueries({ queryKey });
    }, delay);
  }
}
