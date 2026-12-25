"use client";

import { useQuery } from "@tanstack/react-query";
import type { Abi, Address } from "viem";
import { useAccount, usePublicClient } from "wagmi";

import tokenArtifact from "../abis/MembershipTokenERC20Votes.json" assert { type: "json" };

export const MEMBERSHIP_TOKEN_ABI = tokenArtifact.abi as Abi;

export type VotingPower = { balance: bigint; votes: bigint; delegatee: string; decimals: number; symbol: string };

export function useVotingPower(token?: Address) {
  const { address } = useAccount();
  const client = usePublicClient();
  const query = useQuery({
    queryKey: ["votingPower", token, address],
    enabled: Boolean(client && token && address),
    staleTime: 10_000,
    retry: false,
    queryFn: async (): Promise<VotingPower> => {
      const read = (functionName: string, args: unknown[] = []) =>
        client!.readContract({ address: token!, abi: MEMBERSHIP_TOKEN_ABI, functionName, args } as never);
      const [balance, votes, delegatee, decimals, symbol] = await Promise.all([
        read("balanceOf", [address]),
        read("getVotes", [address]),
        read("delegates", [address]),
        read("decimals"),
        read("symbol"),
      ]);
      return { balance: balance as bigint, votes: votes as bigint, delegatee: String(delegatee), decimals: Number(decimals), symbol: String(symbol) };
    },
  });
  return { data: query.data ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}
