"use client";

import { useApiQuery } from "./useApiQuery";
import type { MarketplaceCurrenciesDto } from "../lib/commerce/currencies";
import type { ClaimsResponse, SanctionsResponse, SbtRequirementsResponse, StoreOffersResponse, StoreOrdersResponse } from "../lib/commerce/store";

const options = { staleTime: 10_000, retry: false } as const;

export function useStoreOffers(communityId: number) {
  const q = useApiQuery<StoreOffersResponse>(["store-offers", communityId], `/communities/${communityId}/store/offers`, { ...options, enabled: communityId > 0 });
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}

/** Orders of the community; with `account` the indexer returns only that buyer's orders. */
export function useStoreOrders(communityId: number, account?: string) {
  const query = account ? `?account=${account.toLowerCase()}` : "";
  const q = useApiQuery<StoreOrdersResponse>(["store-orders", communityId, account ?? null], `/communities/${communityId}/marketplace/orders${query}`, {
    ...options,
    enabled: communityId > 0,
  });
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}

export function useOrderClaims(communityId: number, filter: { status?: string; buyer?: string } = {}) {
  const params = new URLSearchParams();
  if (filter.status) params.set("status", filter.status);
  if (filter.buyer) params.set("buyer", filter.buyer.toLowerCase());
  const suffix = params.size > 0 ? `?${params.toString()}` : "";
  const q = useApiQuery<ClaimsResponse>(["order-claims", communityId, filter.status ?? null, filter.buyer ?? null], `/communities/${communityId}/claims${suffix}`, {
    ...options,
    enabled: communityId > 0,
  });
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}

export function useSanctions(communityId: number, onlySuspended = false) {
  const suffix = onlySuspended ? "?suspended=true" : "";
  const q = useApiQuery<SanctionsResponse>(["sanctions", communityId, onlySuspended], `/communities/${communityId}/sanctions${suffix}`, {
    ...options,
    enabled: communityId > 0,
  });
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}

export function useSbtRequirements(communityId: number) {
  const q = useApiQuery<SbtRequirementsResponse>(["sbt-requirements", communityId], `/communities/${communityId}/sbt-requirements`, { ...options, enabled: communityId > 0 });
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}

/** Accepted and pending Marketplace currencies (SHI-331); the investment currency is always accepted. */
export function useMarketplaceCurrencies(communityId: number) {
  const q = useApiQuery<MarketplaceCurrenciesDto>(["marketplace-currencies", communityId], `/communities/${communityId}/marketplace/currencies`, {
    ...options,
    enabled: communityId > 0,
  });
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}
