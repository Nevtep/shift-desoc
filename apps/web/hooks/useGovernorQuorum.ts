"use client";

import { useQuery } from "@tanstack/react-query";
import type { Abi, Address } from "viem";
import { useChainId, usePublicClient } from "wagmi";

import governorArtifact from "../abis/ShiftGovernor.json" assert { type: "json" };
import { useCommunityModules } from "./useCommunityModules";

const ABI = governorArtifact.abi as Abi;

/**
 * The community Governor's quorum percentage, read on chain. Without `proposalId` it is the current value; with
 * one it is the value at that proposal's snapshot (what the Governor enforces for it), never the current one.
 */
export function useGovernorQuorum(communityId: number, proposalId?: bigint | null) {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { modules, isError: modulesFailed, refetch: findModules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const governor = modules?.governor as Address | undefined;
  const forProposal = proposalId !== undefined;
  const read = (functionName: string, args: readonly unknown[] = []) =>
    publicClient!.readContract({ address: governor!, abi: ABI, functionName, args }) as Promise<bigint>;

  const snapshot = useQuery({
    queryKey: ["governor-snapshot", chainId, governor ?? null, proposalId?.toString() ?? null],
    enabled: Boolean(governor && publicClient && proposalId != null),
    staleTime: 30_000,
    retry: false,
    queryFn: async () => {
      // A point in the Governor's clock: seconds, or a block number in communities deployed before SHI-347.
      const timepoint = await read("proposalSnapshot", [proposalId]);
      if (timepoint === 0n) throw new Error("unknown proposal");
      return timepoint.toString();
    },
  });
  const at = forProposal ? (snapshot.data ?? null) : null;

  const quorum = useQuery({
    queryKey: ["governor-quorum", chainId, governor ?? null, forProposal ? at : "latest"],
    enabled: Boolean(governor && publicClient && (!forProposal || at !== null)),
    staleTime: 30_000,
    retry: false,
    queryFn: async () => {
      const [numerator, denominator] = await Promise.all([
        read("quorumNumerator", at === null ? [] : [BigInt(at)]),
        read("quorumDenominator"),
      ]);
      return Number((numerator * 10_000n) / denominator) / 100;
    },
  });

  // Without the Governor's address there is nothing to read: Retry looks for the modules again (SHI-358)
  const unread = modulesFailed && !modules;
  const refetch = () => {
    if (unread) return void findModules?.();
    if (snapshot.isError) void snapshot.refetch();
    void quorum.refetch();
  };
  return { percent: quorum.data ?? null, isError: unread || quorum.isError || snapshot.isError || proposalId === null, refetch };
}
