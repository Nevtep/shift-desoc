"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import { readVerificationState, type VerificationReadClient, type VerificationState } from "../lib/engagements/verification-credit";
import { useCommunityModules } from "./useCommunityModules";

export type VerificationCredit = {
  engagements: Address | undefined;
  account: Address | undefined;
  /** `unread`: the last read failed, also when an earlier one did not. */
  state: "loading" | "unread" | VerificationState;
  refetch: () => void;
};

/** What the connected wallet can do with the verification of an engagement, from the contract and kept up to date. */
export function useVerificationCredit(communityId: number, engagementId: number): VerificationCredit {
  const client = usePublicClient();
  const chainId = useChainId();
  const { status, address } = useAccount();
  const account = status === "connected" ? address : undefined;
  const { modules, isError: modulesFailed, refetch: findModules } = useCommunityModules({ communityId, chainId, enabled: true });
  const engagements = modules?.engagementsManager;
  const query = useQuery({
    queryKey: ["verification-credit", chainId, engagements, communityId, engagementId, account ?? null],
    queryFn: () =>
      readVerificationState(client as VerificationReadClient, {
        engagements: engagements as Address,
        communityId: BigInt(communityId),
        engagementId: BigInt(engagementId),
        account,
      }),
    enabled: Boolean(client && engagements),
    // The outcome becomes final with time, and others can close the verification
    refetchInterval: 30_000,
    retry: false,
  });
  // Without the address of the contract there is nothing to read: look for it again, and the query follows
  const refetch = () => (engagements ? void query.refetch() : findModules());
  const unread = modulesFailed || (modules && !engagements) || query.isError;
  return { engagements, account, state: unread ? "unread" : (query.data ?? "loading"), refetch };
}
