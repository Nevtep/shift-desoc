"use client";

import { useQuery } from "@tanstack/react-query";
import type { Abi, Address } from "viem";
import { useChainId, usePublicClient } from "wagmi";

import governorArtifact from "../abis/ShiftGovernor.json" assert { type: "json" };
import { useCommunityModules } from "./useCommunityModules";

const ABI = governorArtifact.abi as Abi;

/** The community Governor's quorum percentage, read on chain (`quorumNumerator` / `quorumDenominator`). */
export function useGovernorQuorum(communityId: number) {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const governor = modules?.governor as Address | undefined;
  const query = useQuery({
    queryKey: ["governor-quorum", chainId, governor ?? null],
    enabled: Boolean(governor && publicClient),
    staleTime: 30_000,
    retry: false,
    queryFn: async () => {
      const read = (functionName: string) => publicClient!.readContract({ address: governor!, abi: ABI, functionName }) as Promise<bigint>;
      const [numerator, denominator] = await Promise.all([read("quorumNumerator"), read("quorumDenominator")]);
      return Number((numerator * 10_000n) / denominator) / 100;
    },
  });
  return { percent: query.data ?? null, isError: query.isError };
}
