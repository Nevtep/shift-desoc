"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useAccount, useChainId, usePublicClient } from "wagmi";
import type { Address } from "viem";

import { WORK_OFFERS_KEY } from "../lib/community-extension-modules";
import type { PositionDto } from "../lib/positions/positions";
import { createTokenMetaReader, type TokenMeta } from "../lib/treasury/token-meta";
import { sameAddress, type OfferStatus, type WorkOffer, type WorkOfferDto, type WorkOfferEventDto } from "../lib/work-offers/offer";
import { readDeliverable, readHeldTask, readOfferState, type OfferReadClient } from "../lib/work-offers/read-offer";
import { useApiBaseUrl } from "../app/providers";
import { useApiQuery } from "./useApiQuery";
import { useCommunityModules } from "./useCommunityModules";
import { useExtensionModule } from "./useExtensionModule";

/** Deadlines and other people's actions change what is possible while a page is open. */
const CHAIN_REFRESH_MS = 15_000;
export const OFFERS_PAGE_SIZE = 20;
export const HISTORY_PAGE_SIZE = 50;

/** Query keys to refresh after an action, from the chain at once and from the indexer when it catches up. */
export const workOfferKeys = {
  indexer: (communityId: number) => ["work-offers", communityId] as const,
  chain: (communityId: number) => ["work-offers-chain", communityId] as const,
};

export const useWorkOffersModule = (communityId: number) => useExtensionModule(communityId, WORK_OFFERS_KEY);

export type OfferFilters = { status?: OfferStatus; funder?: string; worker?: string; offset?: number };

export function useWorkOfferList(communityId: number, { status, funder, worker, offset = 0 }: OfferFilters) {
  // One more than a page, to know whether another follows
  const params = new URLSearchParams({ limit: String(OFFERS_PAGE_SIZE + 1), offset: String(offset) });
  if (status) params.set("status", status);
  if (funder) params.set("funder", funder);
  if (worker) params.set("worker", worker);
  const path = `/communities/${communityId}/work-offers?${params}`;
  const query = useApiQuery<{ offers: WorkOfferDto[] }>([...workOfferKeys.indexer(communityId), "list", path], path, {
    staleTime: 10_000,
    retry: false,
    enabled: communityId > 0,
  });
  const rows = query.data?.offers ?? null;
  return {
    offers: rows?.slice(0, OFFERS_PAGE_SIZE) ?? null,
    hasMore: (rows?.length ?? 0) > OFFERS_PAGE_SIZE,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

/** The indexer's record of one offer with its history, newest first. `isMissing`: the indexer does not know it (yet). */
export function useWorkOfferRecord(communityId: number, moduleAddress: string, offerId: string, limit = HISTORY_PAGE_SIZE) {
  const path = `/communities/${communityId}/work-offers/${moduleAddress.toLowerCase()}/${offerId}?limit=${limit}`;
  const query = useApiQuery<{ offer: WorkOfferDto; history: WorkOfferEventDto[] }>([...workOfferKeys.indexer(communityId), "detail", path], path, {
    staleTime: 10_000,
    retry: false,
    enabled: communityId > 0,
    placeholderData: (previous) => previous,
  });
  const isMissing = query.isError && /\b404\b/.test(query.error instanceof Error ? query.error.message : "");
  return {
    offer: query.data?.offer ?? null,
    history: query.data?.history ?? null,
    isLoading: query.isLoading,
    isMissing,
    isError: query.isError && !isMissing,
    refetch: query.refetch,
  };
}

/** The connected account's task: the contract says which offer, the indexer also knows tasks in a replaced module. */
export function useMyTask(communityId: number) {
  const { address } = useAccount();
  const client = usePublicClient();
  const { address: moduleAddress, isLoading: moduleLoading, isError: moduleError } = useWorkOffersModule(communityId);
  const chain = useQuery({
    queryKey: [...workOfferKeys.chain(communityId), "held", moduleAddress ?? null, address ?? null],
    enabled: Boolean(client && moduleAddress && address),
    refetchInterval: CHAIN_REFRESH_MS,
    retry: false,
    queryFn: async () => {
      const read = client as unknown as OfferReadClient;
      const offerId = await readHeldTask(read, moduleAddress!, address!);
      if (offerId === 0n) return null;
      const state = await readOfferState(read, { moduleAddress: moduleAddress!, offerId, modules: {}, positionsOf: async () => [] });
      return state ? { moduleAddress: moduleAddress!, offerId, deadline: state.offer.deadline, now: state.facts.now } : null;
    },
  });
  const indexed = useApiQuery<{ tasks: WorkOfferDto[] }>(
    [...workOfferKeys.indexer(communityId), "task", address ?? null],
    `/communities/${communityId}/work-tasks/${address}`,
    { staleTime: 10_000, retry: false, enabled: communityId > 0 && Boolean(address) }
  );
  const tasks = useMemo(() => {
    const now = chain.data?.now ?? Math.floor(Date.now() / 1000);
    // The current contract answers for itself; the indexer may still list a task that was just delivered
    const older = (indexed.data?.tasks ?? [])
      .filter((task) => !chain.isSuccess || !sameAddress(task.moduleAddress, moduleAddress))
      .map((task) => ({ moduleAddress: task.moduleAddress as Address, offerId: BigInt(task.offerId), deadline: task.deadline === null ? null : Number(task.deadline), now }));
    return [...(chain.data ? [chain.data] : []), ...older];
  }, [chain.data, chain.isSuccess, indexed.data, moduleAddress]);
  return {
    tasks,
    connected: Boolean(address),
    isLoading: Boolean(address) && (moduleLoading || chain.isLoading || indexed.isLoading),
    // Nothing found is only certain when the contract answered
    isError: tasks.length === 0 && (moduleError || chain.isError),
  };
}

/** The offer as its own contract has it now, with everything needed to know what the connected account can do. */
export function useOfferState(communityId: number, moduleAddress: Address, offerId: bigint, enabled: boolean) {
  const chainId = useChainId();
  const { address: account } = useAccount();
  const client = usePublicClient();
  const baseUrl = useApiBaseUrl();
  const { modules, isError: modulesError, refetch: findModules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const query = useQuery({
    queryKey: [...workOfferKeys.chain(communityId), "state", moduleAddress.toLowerCase(), offerId.toString(), account ?? null],
    enabled: Boolean(enabled && client && modules),
    refetchInterval: CHAIN_REFRESH_MS,
    retry: false,
    queryFn: () =>
      readOfferState(client as unknown as OfferReadClient, {
        moduleAddress,
        offerId,
        account,
        modules: modules!,
        positionsOf: async (holder) => {
          const response = await fetch(`${baseUrl}/communities/${communityId}/positions?holder=${holder.toLowerCase()}&status=assigned&limit=200`);
          if (!response.ok) throw new Error(`Request failed with ${response.status}`);
          return ((await response.json()) as { items: PositionDto[] }).items;
        },
      }),
  });
  return {
    /** null: the contract has no such offer. undefined: not read. */
    state: query.data,
    isLoading: enabled && !modulesError && (query.isLoading || !modules),
    isError: modulesError || query.isError,
    // Without the modules there is nothing to read: look for them again, and the query follows
    refetch: () => (modules ? void query.refetch() : findModules?.()),
  };
}

/** The connected worker's engagements that the offer's contract would accept. */
export function useDeliverable(communityId: number, offer: WorkOffer, worker: Address) {
  const client = usePublicClient();
  const baseUrl = useApiBaseUrl();
  const query = useQuery({
    queryKey: [...workOfferKeys.chain(communityId), "deliverable", offer.moduleAddress, offer.offerId.toString(), worker],
    enabled: Boolean(client),
    refetchInterval: CHAIN_REFRESH_MS,
    retry: false,
    queryFn: async () => {
      // The chain alone answers for the newest ones; without the indexer an older one may be missing
      const indexed = await fetch(`${baseUrl}/engagements?communityId=${communityId}&participant=${worker.toLowerCase()}&limit=100`)
        .then(async (response) => (response.ok ? ((await response.json()) as { items: Array<{ engagementId: number | string }> }).items : []))
        .catch(() => []);
      return readDeliverable(client as unknown as OfferReadClient, offer, worker, indexed.map((item) => BigInt(item.engagementId)));
    },
  });
  return { engagements: query.data ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}

/** Decimals and symbol of the currencies on screen, by lowercase address; a missing entry is unknown. */
export function useCurrencies(addresses: readonly string[]): Record<string, TokenMeta> {
  const client = usePublicClient();
  const tokens = useMemo(() => [...new Set(addresses.map((a) => a.toLowerCase()))].sort(), [addresses]);
  const query = useQuery({
    queryKey: ["token-meta", ...tokens],
    enabled: Boolean(client) && tokens.length > 0,
    staleTime: 300_000,
    queryFn: async () => {
      const read = createTokenMetaReader(client as never);
      const entries = await Promise.all(tokens.map(async (token) => [token, await read(token as Address)] as const));
      return Object.fromEntries(entries.filter((entry): entry is [string, TokenMeta] => entry[1] !== null));
    },
  });
  return query.data ?? {};
}
