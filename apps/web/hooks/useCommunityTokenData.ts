"use client";

import { useEffect, useState } from "react";
import { erc20Abi, type Abi } from "viem";
import { usePublicClient } from "wagmi";

import communityTokenArtifact from "../abis/CommunityToken.json" assert { type: "json" };
import { useApiQuery } from "./useApiQuery";
import { onchainDecimals, type TokenDto } from "../lib/economy/community-token";

export function useCommunityTokenData(communityId: number) {
  const query = useApiQuery<TokenDto>(["community-token", communityId], `/communities/${communityId}/token`, {
    staleTime: 10_000,
    retry: false,
    enabled: Number.isFinite(communityId) && communityId > 0,
  });
  return { data: query.data ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}

/** Live on-chain token state of the always-backed community token (SHI-280). */
export type CommunityTokenOnchain = {
  decimals: number | null;
  symbol: string;
  totalSupply: bigint;
  maxSupply: bigint;
  paused: boolean;
  treasury: string;
  redemptionFeeBps: bigint;
  usdc: `0x${string}`;
  /** USDC held by the token contract (the reserve). */
  reserve: bigint;
};

export type CommunityTokenOnchainResult = { state: CommunityTokenOnchain | null; status: "idle" | "loading" | "ready" | "error" };

const TOKEN_ABI = communityTokenArtifact.abi as Abi;

export function useCommunityTokenOnchain(token?: string, refreshKey = 0): CommunityTokenOnchainResult {
  const client = usePublicClient();
  const [result, setResult] = useState<CommunityTokenOnchainResult>({ state: null, status: "idle" });

  useEffect(() => {
    let cancelled = false;
    if (!token || !client) {
      setResult({ state: null, status: "idle" });
      return;
    }
    setResult((prev) => ({ state: prev.state, status: "loading" }));
    const read = (functionName: string) => client.readContract({ address: token as `0x${string}`, abi: TOKEN_ABI, functionName } as never);
    (async () => {
      const [decimals, symbol, totalSupply, maxSupply, paused, treasury, fee, usdc] = await Promise.all([
        read("decimals"),
        read("symbol"),
        read("totalSupply"),
        read("maxSupply"),
        read("paused"),
        read("treasury"),
        read("getEffectiveRedemptionFee"),
        read("USDC"),
      ]);
      const reserve = (await client.readContract({ address: usdc as `0x${string}`, abi: erc20Abi, functionName: "balanceOf", args: [token as `0x${string}`] })) as bigint;
      if (cancelled) return;
      setResult({
        status: "ready",
        state: {
          decimals: onchainDecimals(decimals),
          symbol: String(symbol),
          totalSupply: totalSupply as bigint,
          maxSupply: maxSupply as bigint,
          paused: Boolean(paused),
          treasury: String(treasury),
          redemptionFeeBps: fee as bigint,
          usdc: usdc as `0x${string}`,
          reserve,
        },
      });
    })().catch(() => !cancelled && setResult({ state: null, status: "error" }));
    return () => {
      cancelled = true;
    };
  }, [token, client, refreshKey]);

  return result;
}

export type TokenHolder = { balance: bigint; /** USDC allowance the holder gave the token (for minting). */ allowance: bigint; /** The holder's own USDC balance (what minting spends). */ usdcBalance: bigint };

/** Community-token balance and USDC allowance of `owner`; null until read or when a read fails. */
export function useTokenHolder(token?: string, usdc?: string, owner?: string, refreshKey = 0): TokenHolder | null {
  const client = usePublicClient();
  const [holder, setHolder] = useState<TokenHolder | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!token || !usdc || !owner || !client) {
      setHolder(null);
      return;
    }
    Promise.all([
      client.readContract({ address: token as `0x${string}`, abi: TOKEN_ABI, functionName: "balanceOf", args: [owner] } as never),
      client.readContract({ address: usdc as `0x${string}`, abi: erc20Abi, functionName: "allowance", args: [owner as `0x${string}`, token as `0x${string}`] }),
      client.readContract({ address: usdc as `0x${string}`, abi: erc20Abi, functionName: "balanceOf", args: [owner as `0x${string}`] }),
    ])
      .then(([balance, allowance, usdcBalance]) => !cancelled && setHolder({ balance: balance as bigint, allowance: allowance as bigint, usdcBalance: usdcBalance as bigint }))
      .catch(() => !cancelled && setHolder(null));
    return () => {
      cancelled = true;
    };
  }, [token, usdc, owner, client, refreshKey]);

  return holder;
}
