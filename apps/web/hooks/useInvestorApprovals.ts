"use client";

import { useQuery } from "@tanstack/react-query";
import type { Abi } from "viem";
import { useChainId, usePublicClient } from "wagmi";

import cohortRegistryArtifact from "../abis/CohortRegistry.json" assert { type: "json" };
import { useApiQuery } from "./useApiQuery";
import { useCommunityModules } from "./useCommunityModules";
import { approvalQuery, type InvestorApprovalsDto } from "../lib/economy/approvals";

const REGISTRY_ABI = cohortRegistryArtifact.abi as Abi;
const ZERO = /^0x0{40}$/i;

/** Investor approval of one replacement address (kind 1 router, 2 cohort manager); idle until both are valid. */
export function useInvestorApprovals(communityId: number, kind: number, target: string) {
  const qs = approvalQuery(kind, target);
  const query = useApiQuery<InvestorApprovalsDto>(["investor-approvals", communityId, qs], `/communities/${communityId}/investor-approvals${qs ?? ""}`, {
    staleTime: 10_000,
    retry: false,
    enabled: communityId > 0 && qs !== null,
  });
  return { data: query.data ?? null, isLoading: query.isLoading && qs !== null, isError: query.isError, refetch: query.refetch };
}

/** InvestorApproval address, read from CohortRegistry (set once at deploy); null when not wired. */
export function useInvestorApprovalAddress(communityId: number): `0x${string}` | null {
  const chainId = useChainId();
  const client = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const registry = modules?.cohortRegistry as `0x${string}` | undefined;
  const query = useQuery({
    queryKey: ["investor-approval-address", chainId, registry],
    enabled: Boolean(client && registry),
    staleTime: 60_000,
    retry: false,
    queryFn: async () => (await client!.readContract({ address: registry!, abi: REGISTRY_ABI, functionName: "investorApproval" })) as `0x${string}`,
  });
  const address = query.data;
  return address && !ZERO.test(address) ? address : null;
}
