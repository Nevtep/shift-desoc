"use client";

import { useMemo } from "react";

import { useApiQuery } from "./useApiQuery";
import type { OfferDto, OrdersResponse } from "../lib/commerce/marketplace";

export function useMarketplaceOffers(communityId: number) {
  const q = useApiQuery<{ communityId: number; offers: OfferDto[] }>(["marketplace-offers", communityId], `/communities/${communityId}/marketplace/offers`, {
    staleTime: 10_000,
    retry: false,
    enabled: communityId > 0,
  });
  // Stable reference while there is no data: consumers use it as an effect dependency.
  const offers = useMemo(() => q.data?.offers ?? [], [q.data]);
  return { offers, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}

export function useMarketplaceOrders(communityId: number, account?: string) {
  const suffix = account ? `?account=${account.toLowerCase()}` : "";
  const q = useApiQuery<OrdersResponse>(["marketplace-orders", communityId, account ?? ""], `/communities/${communityId}/marketplace/orders${suffix}`, {
    staleTime: 10_000,
    retry: false,
    enabled: communityId > 0,
  });
  return { data: q.data ?? null, isLoading: q.isLoading, isError: q.isError, refetch: q.refetch };
}
