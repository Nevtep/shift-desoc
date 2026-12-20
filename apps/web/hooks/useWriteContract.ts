"use client";

import { useCallback, useMemo } from "react";
import { useDeployContract as useWagmiDeployContract, useWriteContract as useWagmiWriteContract } from "wagmi";

import { getWriteSurfaceI18n } from "../lib/i18n-write-surface";
import { getChainName, getDefaultChainId } from "../lib/chains/registry";

/** A refused network, in words the user can act on; any other error as it came. */
function explain<T>(error: T, chainId: number): T | Error {
  for (let e = error as { name?: string; cause?: unknown } | null | undefined, depth = 0; e && depth < 6; e = e.cause as typeof e, depth += 1) {
    if (e.name === "ChainMismatchError") {
      return new Error(getWriteSurfaceI18n().walletOnAnotherNetwork.replace("{network}", getChainName(chainId)), { cause: error });
    }
  }
  return error;
}

/** Sends only on the network of the Manager: it names it in the request, and refuses a request for another one. */
function useManagerNetwork<T>(send: T): T {
  const chainId = getDefaultChainId();
  return useCallback(
    async (request: { chainId?: number }) => {
      if ((request.chainId ?? chainId) !== chainId) {
        throw new Error(`The call is for ${getChainName(request.chainId!)} and the Manager uses ${getChainName(chainId)}: nothing was sent`);
      }
      try {
        return await (send as (request: object) => Promise<unknown>)({ ...request, chainId });
      } catch (error) {
        throw explain(error, chainId);
      }
    },
    [send, chainId]
  ) as T;
}

/**
 * The only way the Manager writes to a contract (SHI-349). Without a chain id, wagmi sends to whatever network the wallet is
 * on. This one names the network of the Manager, where the call was read and simulated, so a wallet elsewhere is refused, and
 * so is a request for another network.
 */
export function useWriteContract() {
  const chainId = getDefaultChainId();
  const write = useWagmiWriteContract();
  const writeContractAsync = useManagerNetwork(write.writeContractAsync);
  const error = useMemo(() => explain(write.error, chainId), [write.error, chainId]);
  return { writeContractAsync, isPending: write.isPending, error };
}

/**
 * The same for creating a contract. The wallet is asked when the contract is sent, so it does not matter on which network it
 * was when it connected (SHI-353).
 */
export function useDeployContract() {
  return { deployContractAsync: useManagerNetwork(useWagmiDeployContract().deployContractAsync) };
}
