"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useChainId, usePublicClient } from "wagmi";
import type { Abi, Address } from "viem";

import credentialManagerArtifact from "../abis/CredentialManager.json" assert { type: "json" };
import { getContractConfig } from "../lib/contracts";
import { MEMBERSHIP_INVITES_KEY, type InviteDto, type MemberDto, type MemberStatus } from "../lib/members/members";
import { useApiQuery } from "./useApiQuery";

export const CREDENTIAL_MANAGER_ABI = credentialManagerArtifact.abi as Abi;

const valid = (communityId: number) => Number.isFinite(communityId) && communityId > 0;

export function useMembers(communityId: number, status: MemberStatus = "member") {
  const query = useApiQuery<{ items: MemberDto[] }>(
    ["members", communityId, status],
    `/communities/${communityId}/members?status=${status}`,
    { staleTime: 10_000, retry: false, enabled: valid(communityId) }
  );
  return { members: query.data?.items ?? [], isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}

export function useInvites(communityId: number, filter: { invitee?: string; status?: string } = {}) {
  const params = new URLSearchParams();
  if (filter.invitee) params.set("invitee", filter.invitee.toLowerCase());
  if (filter.status) params.set("status", filter.status);
  const qs = params.toString();
  const query = useApiQuery<{ items: InviteDto[] }>(
    ["invites", communityId, qs],
    `/communities/${communityId}/invites${qs ? `?${qs}` : ""}`,
    { staleTime: 10_000, retry: false, enabled: valid(communityId) }
  );
  return { invites: query.data?.items ?? [], isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}

/** On-chain membership gate: CredentialManager.isMember(account). Null while unknown. */
export function useIsMember(credentialManager: Address | undefined, account: Address | undefined) {
  const publicClient = usePublicClient();
  const query = useQuery({
    queryKey: ["isMember", credentialManager, account],
    enabled: Boolean(publicClient && credentialManager && account),
    staleTime: 10_000,
    retry: false,
    queryFn: async () =>
      Boolean(
        await publicClient!.readContract({
          address: credentialManager!,
          abi: CREDENTIAL_MANAGER_ABI,
          functionName: "isMember",
          args: [account!],
        })
      ),
  });
  return { isMember: query.data ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch };
}

/** MembershipInvites address registered in CommunityRegistry.extensionModules (zero/unregistered => undefined). */
export function useMembershipInvitesAddress(communityId: number) {
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const registry = useMemo(() => {
    try {
      return getContractConfig("communityRegistry", chainId);
    } catch {
      return null;
    }
  }, [chainId]);
  const query = useQuery({
    queryKey: ["membershipInvitesAddress", chainId, communityId],
    enabled: Boolean(publicClient && registry && valid(communityId)),
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const value = (await publicClient!.readContract({
        address: registry!.address,
        abi: registry!.abi,
        functionName: "extensionModules",
        args: [BigInt(communityId), MEMBERSHIP_INVITES_KEY],
      })) as string;
      return /^0x0{40}$/i.test(value) ? undefined : (value as Address);
    },
  });
  return { address: query.data, isLoading: query.isLoading };
}
