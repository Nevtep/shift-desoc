"use client";

import { useQuery } from "@tanstack/react-query";
import { useChainId, usePublicClient } from "wagmi";
import type { Address } from "viem";

import { checkCommunityToken, CREATE2_DEPLOYER, hasCode, pickCommunityTokens, readTokenState, type TokenReadClient } from "../lib/addons/community-token";
import { useSbtAddons } from "./useSbtAddons";

/** One read of the chain. `data` is undefined while loading and after a failure, also when an earlier read had worked. */
function useTokenRead<T>(key: readonly unknown[], enabled: boolean, read: (client: TokenReadClient) => Promise<T>) {
  const chainId = useChainId();
  const client = usePublicClient() as unknown as TokenReadClient | undefined;
  const query = useQuery({
    queryKey: ["community-token", chainId, ...key],
    enabled: Boolean(client) && enabled,
    retry: false,
    queryFn: () => read(client!),
  });
  return { data: query.isError ? undefined : query.data, isFetching: query.isFetching, isError: query.isError, refetch: query.refetch };
}

/**
 * The community tokens installed as add-ons of this SBT contract. `data` undefined never means "none". The list is the one
 * of the Add-ons panel, so an add or a removal there shows here too; `refetch` reads it again for both.
 */
export function useInstalledTokens(sbt: Address | undefined) {
  const addons = useSbtAddons(sbt);
  const list = addons.isError ? undefined : addons.data;
  const tokens = useTokenRead(["installed", sbt ?? null, list ?? null], Boolean(sbt && list), (client) => pickCommunityTokens(client, sbt!, list!));
  const isError = addons.isError || tokens.isError;
  return { data: isError ? undefined : tokens.data, isFetching: addons.isFetching || tokens.isFetching, isError, refetch: addons.refetch };
}

/** Whether this network has the contract that creates the tokens. */
export const useHasTokenDeployer = () => useTokenRead(["deployer"], true, (client) => hasCode(client, CREATE2_DEPLOYER));

/** A node one block behind may not have a token created a moment ago: about 10 s before it says that there is no contract. */
const NEW_CODE_WAIT = { tries: 6, delayMs: 2000 };

/** The checks of a token that is not installed yet. While it waits for the code, `isFetching` is true. */
export const useTokenCheck = (address: Address | null, community: { sbt: Address; accessManager: Address } | null) =>
  useTokenRead(["check", address, community?.sbt ?? null, community?.accessManager ?? null], Boolean(address && community), (client) =>
    checkCommunityToken(client, address!, community!, NEW_CODE_WAIT)
  );

/** Name, supply, the balance of `account` and what every action pays. */
export const useTokenState = (address: Address, registry: Address, account: Address | undefined) =>
  useTokenRead(["state", address, registry, account ?? null], true, (client) => readTokenState(client, address, registry, account));
