"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import type { Abi, Address } from "viem";

import credentialManagerArtifact from "../abis/CredentialManager.json" assert { type: "json" };
import { MEMBERSHIP_INVITES_KEY } from "../lib/community-extension-modules";
import type { InviteDto, MemberDto, MemberStatus } from "../lib/members/members";
import { useApiQuery } from "./useApiQuery";
import { useExtensionModule } from "./useExtensionModule";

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
  const { address, isLoading } = useExtensionModule(communityId, MEMBERSHIP_INVITES_KEY);
  return { address, isLoading };
}
