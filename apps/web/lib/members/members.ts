import { keccak256, stringToBytes, stringToHex } from "viem";

/** CredentialManager.MEMBER_COURSE = bytes32("community-member"). */
export const MEMBER_COURSE_ID = stringToHex("community-member", { size: 32 });

/** Key under which the deploy registers MembershipInvites in CommunityRegistry.extensionModules. */
export const MEMBERSHIP_INVITES_KEY = keccak256(stringToBytes("membershipInvites"));

export type MemberStatus = "requested" | "member" | "revoked" | "rejected" | "withdrawn";
export type InviteStatus = "open" | "accepted" | "cancelled";

export type MemberDto = {
  id: string;
  communityId: number;
  account: string;
  status: MemberStatus;
  tokenId: string | null;
  updatedAtBlock: string;
};

export type InviteDto = {
  id: string;
  communityId: number;
  invitee: string;
  inviter: string;
  status: InviteStatus;
  expiresAt: string;
  tokenId: string | null;
};

export function buildJoinLink(communityId: number, origin: string): string {
  return `${origin}/communities/${communityId}/join`;
}

export function effectiveInviteStatus(
  invite: Pick<InviteDto, "status" | "expiresAt">,
  nowSeconds: number
): InviteStatus | "expired" {
  if (invite.status === "open" && Number(invite.expiresAt) < nowSeconds) return "expired";
  return invite.status;
}

export function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}
