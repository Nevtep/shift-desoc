import { stringToHex } from "viem";

/** CredentialManager.MEMBER_COURSE = bytes32("community-member"). */
export const MEMBER_COURSE_ID = stringToHex("community-member", { size: 32 });

export const isMemberCourse = (courseId: string): boolean =>
  courseId.toLowerCase() === MEMBER_COURSE_ID.toLowerCase();

export const buildMemberId = (communityId: number, account: string) => `${communityId}:${account.toLowerCase()}`;

type Meta = { blockNumber: bigint; txHash: string };

export type MemberStatus = "requested" | "member" | "revoked" | "rejected" | "withdrawn";

export type MemberState = {
  communityId: number;
  account: string;
  status: MemberStatus;
  appId: bigint | null;
  tokenId: bigint | null;
  updatedAtBlock: bigint;
  lastEventTxHash: string;
};

export type MemberEvent =
  | ({ kind: "applied"; communityId: number; account: string; appId: bigint } & Meta)
  | ({ kind: "issued"; communityId: number; account: string; tokenId: bigint } & Meta)
  | ({ kind: "revoked"; communityId: number; account: string; tokenId: bigint } & Meta)
  | ({ kind: "closed"; outcome: "rejected" | "withdrawn"; communityId: number; account: string; appId: bigint } & Meta);

export function reduceMember(current: MemberState | null, event: MemberEvent): MemberState {
  const account = event.account.toLowerCase();
  const base: MemberState = current ?? {
    communityId: event.communityId,
    account,
    status: "requested",
    appId: null,
    tokenId: null,
    updatedAtBlock: event.blockNumber,
    lastEventTxHash: event.txHash,
  };
  const stamp = { updatedAtBlock: event.blockNumber, lastEventTxHash: event.txHash };

  switch (event.kind) {
    case "applied":
      // An application never downgrades an active member.
      if (current?.status === "member") return { ...current, ...stamp };
      return { ...base, status: "requested", appId: event.appId, ...stamp };
    case "issued":
      return { ...base, status: "member", tokenId: event.tokenId, ...stamp };
    case "revoked":
      // Only the revocation of the current membership token ends membership.
      if (current?.status !== "member" || current.tokenId !== event.tokenId) return current ?? base;
      return { ...current, status: "revoked", ...stamp };
    case "closed":
      // Rejection or withdrawal only closes the still-open request it names (rejectApplication / withdrawApplication).
      if (current?.status !== "requested" || current.appId !== event.appId) return current ?? base;
      return { ...current, status: event.outcome, ...stamp };
  }
}

export type InviteStatus = "open" | "accepted" | "cancelled";

export type InviteState = {
  communityId: number;
  invitee: string;
  inviter: string;
  status: InviteStatus;
  expiresAt: bigint;
  tokenId: bigint | null;
  updatedAtBlock: bigint;
  lastEventTxHash: string;
};

export type InviteEvent =
  | ({ kind: "sent"; communityId: number; invitee: string; inviter: string; expiresAt: bigint } & Meta)
  | ({ kind: "cancelled"; communityId: number; invitee: string; inviter: string } & Meta)
  | ({ kind: "accepted"; communityId: number; invitee: string; inviter: string; tokenId: bigint } & Meta);

export const buildInviteId = (communityId: number, invitee: string) => `${communityId}:${invitee.toLowerCase()}`;

export function reduceInvite(current: InviteState | null, event: InviteEvent): InviteState {
  const stamp = { updatedAtBlock: event.blockNumber, lastEventTxHash: event.txHash };
  const base: InviteState = current ?? {
    communityId: event.communityId,
    invitee: event.invitee.toLowerCase(),
    inviter: event.inviter.toLowerCase(),
    status: "open",
    expiresAt: 0n,
    tokenId: null,
    ...stamp,
  };
  switch (event.kind) {
    case "sent":
      // A new invitation replaces any earlier terminal one for the same invitee.
      return { ...base, inviter: event.inviter.toLowerCase(), status: "open", expiresAt: event.expiresAt, tokenId: null, ...stamp };
    case "cancelled":
      return { ...base, status: "cancelled", ...stamp };
    case "accepted":
      return { ...base, status: "accepted", tokenId: event.tokenId, ...stamp };
  }
}
