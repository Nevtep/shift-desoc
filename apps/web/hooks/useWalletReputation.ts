"use client";

import { useApiQuery } from "./useApiQuery";
import { isWalletAddress, walletReputationPath } from "../lib/profile/reputation";

/** Raw `GET /wallets/:address/reputation` body; parse with `parseWalletReputation` (null means unavailable). */
export function useWalletReputation(address: string) {
  return useApiQuery<unknown>(["wallet-reputation", address.toLowerCase()], walletReputationPath(address), {
    staleTime: 15_000,
    retry: false,
    enabled: isWalletAddress(address)
  });
}
