"use client";

import { useQuery } from "@tanstack/react-query";
import type { Abi, Address } from "viem";
import { useChainId, usePublicClient } from "wagmi";

import governorArtifact from "../abis/ShiftGovernor.json" assert { type: "json" };
import { useCommunityModules } from "./useCommunityModules";

const ABI = governorArtifact.abi as Abi;
const PENDING = 0;
const CANCELED = 2;

/** `pending`: the vote has not opened yet. */
export type ProposalSchedule = { opens: Date; closes: Date; pending: boolean };

/**
 * When the vote on a proposal opens and closes, read from the community Governor. It is `null` when there is no date
 * to show: the read failed, the proposal is unknown or cancelled, or the Governor does not count seconds. Communities
 * deployed before SHI-347 count blocks, and a block number must never be shown as a date.
 */
export function useProposalSchedule(communityId: number, proposalId: bigint | null): ProposalSchedule | null {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const governor = modules?.governor as Address | undefined;

  const { data } = useQuery({
    queryKey: ["proposal-schedule", chainId, governor ?? null, proposalId?.toString() ?? null],
    enabled: Boolean(governor && publicClient && proposalId !== null),
    staleTime: 30_000,
    // A page left open must notice when the vote opens
    refetchInterval: (query) => (query.state.data?.pending ? 30_000 : false),
    retry: false,
    queryFn: async (): Promise<ProposalSchedule | null> => {
      const read = (functionName: string, args: readonly unknown[] = []) =>
        publicClient!.readContract({ address: governor!, abi: ABI, functionName, args });
      const mode = String(await read("CLOCK_MODE"));
      if (new URLSearchParams(mode).get("mode") !== "timestamp") return null;
      const [state, snapshot, deadline] = await Promise.all([
        read("state", [proposalId]),
        read("proposalSnapshot", [proposalId]),
        read("proposalDeadline", [proposalId]),
      ]);
      if (Number(state) === CANCELED || !snapshot) return null;
      return {
        opens: new Date(Number(snapshot) * 1000),
        closes: new Date(Number(deadline) * 1000),
        pending: Number(state) === PENDING,
      };
    },
  });
  return data ?? null;
}
