"use client";

import { useEffect, useState } from "react";
import type { Abi } from "viem";
import { usePublicClient } from "wagmi";

import communityTokenArtifact from "../abis/CommunityToken.json" assert { type: "json" };

const ABI = communityTokenArtifact.abi as Abi;

export type CommunityTokenState = {
  backingMode: number;
  totalSupply: bigint;
  maxSupply: bigint;
  paused: boolean;
  treasury: string;
  redemptionFeeBps: bigint;
};

/** Live on-chain token state (mode, supply, pause, treasury, effective fee). Null until read. */
export function useCommunityTokenState(token?: string, refreshKey = 0) {
  const client = usePublicClient();
  const [state, setState] = useState<CommunityTokenState | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!token || !client) {
      setState(null);
      return;
    }
    const read = (functionName: string) => client.readContract({ address: token as `0x${string}`, abi: ABI, functionName } as never);
    Promise.all([read("backingMode"), read("totalSupply"), read("maxSupply"), read("paused"), read("treasury"), read("getEffectiveRedemptionFee")])
      .then(([backingMode, totalSupply, maxSupply, paused, treasury, fee]) => {
        if (!cancelled)
          setState({
            backingMode: Number(backingMode),
            totalSupply: totalSupply as bigint,
            maxSupply: maxSupply as bigint,
            paused: Boolean(paused),
            treasury: String(treasury),
            redemptionFeeBps: fee as bigint,
          });
      })
      .catch(() => !cancelled && setState(null));
    return () => {
      cancelled = true;
    };
  }, [token, client, refreshKey]);

  return state;
}
