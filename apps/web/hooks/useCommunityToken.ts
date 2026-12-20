"use client";

import { useQuery } from "@tanstack/react-query";
import { useChainId, usePublicClient } from "wagmi";
import type { Address } from "viem";

import {
  checkCommunityToken,
  COMMUNITY_TOKEN_ABI,
  findCommunityTokens,
  readTokenInfo,
  type TokenReadClient,
} from "../lib/addons/community-token";

/**
 * The community tokens installed as add-ons of this SBT contract, read from the chain. `tokens` is undefined while loading
 * and when the read failed: never take that for "none".
 */
export function useInstalledTokens(sbt: Address | undefined) {
  const chainId = useChainId();
  const client = usePublicClient() as unknown as TokenReadClient | undefined;
  const query = useQuery({
    queryKey: ["community-token", "installed", chainId, sbt ?? null],
    enabled: Boolean(client && sbt),
    retry: false,
    queryFn: () => findCommunityTokens(client!, sbt!),
  });
  return { tokens: query.isError ? undefined : query.data, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}

/** Name, supply, what each listed action pays and the balance of `account`. */
export function useTokenState(address: Address, account: Address | undefined, actionIds: readonly number[]) {
  const chainId = useChainId();
  const client = usePublicClient() as unknown as TokenReadClient | undefined;
  const query = useQuery({
    queryKey: ["community-token", "state", chainId, address, account ?? null, actionIds.join()],
    enabled: Boolean(client),
    retry: false,
    queryFn: async () => {
      const [info, balance, amounts] = await Promise.all([
        readTokenInfo(client!, address),
        account ? (client!.readContract({ address, abi: COMMUNITY_TOKEN_ABI, functionName: "balanceOf", args: [account] }) as Promise<bigint>) : null,
        Promise.all(
          actionIds.map((id) => client!.readContract({ address, abi: COMMUNITY_TOKEN_ABI, functionName: "amountOf", args: [BigInt(id)] }) as Promise<bigint>)
        ),
      ]);
      return { ...info, balance, amounts: new Map(actionIds.map((id, i) => [id, amounts[i]!])) };
    },
  });
  return { state: query.isError ? undefined : query.data, isError: query.isError, refetch: query.refetch };
}

/** The checks of a token that is not installed yet. */
export function useTokenCheck(address: Address | null, community: { sbt: Address; accessManager: Address }) {
  const chainId = useChainId();
  const client = usePublicClient() as unknown as TokenReadClient | undefined;
  const query = useQuery({
    queryKey: ["community-token", "check", chainId, address, community.sbt, community.accessManager],
    enabled: Boolean(client && address),
    retry: false,
    queryFn: () => checkCommunityToken(client!, address!, community),
  });
  return { check: query.isError ? undefined : query.data, isChecking: query.isFetching, isError: query.isError, refetch: query.refetch };
}
