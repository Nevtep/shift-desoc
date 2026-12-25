"use client";

import { useAccount, useChainId } from "wagmi";
import type { Abi } from "viem";

import membershipInvitesArtifact from "../../abis/MembershipInvites.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { CREDENTIAL_MANAGER_ABI, useInvites, useIsMember, useMembershipInvitesAddress } from "../../hooks/useMembers";
import { getMembersI18n } from "../../lib/i18n-members";
import { MEMBER_COURSE_ID, effectiveInviteStatus, shortAddress } from "../../lib/members/members";
import { MembershipBadge } from "./membership-badge";
import { TxButton } from "./tx-button";
import { moduleReadFallback } from "../ui/module-read-notice";

const INVITES_ABI = membershipInvitesArtifact.abi as Abi;

/** Landing page of an invite link: accept an open invitation or fall back to a join request. */
export function JoinPanel({ communityId }: { communityId: number }) {
  const t = getMembersI18n();
  const chainId = useChainId();
  const account = useAccount();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesRead;
  const { address: invitesAddress } = useMembershipInvitesAddress(communityId);
  const { isMember, refetch } = useIsMember(modules?.credentialManager, account.address);
  const { invites } = useInvites(communityId, { invitee: account.address, status: "open" });
  const now = Math.floor(Date.now() / 1000);
  const openInvite = account.address
    ? invites.find((i) => effectiveInviteStatus(i, now) === "open" && i.invitee.toLowerCase() === account.address!.toLowerCase())
    : undefined;

  if (account.status !== "connected") return <p>{t.walletDisconnected}</p>;
  const fallback = moduleReadFallback(modulesRead, modules?.credentialManager, <p role="alert">{t.moduleMissing}</p>);
  if (fallback || !modules?.credentialManager) return <>{fallback}</>;

  return (
    <div className="card-tight space-y-4">
      <MembershipBadge communityId={communityId} />
      {isMember ? (
        <p>{t.joinAlreadyMember}</p>
      ) : openInvite ? (
        <>
          <h2 className="text-lg font-semibold">{t.acceptTitle}</h2>
          <p className="text-sm">
            {t.colInviter}: <span className="font-mono">{shortAddress(openInvite.inviter)}</span>
          </p>
          <TxButton
            address={invitesAddress}
            abi={INVITES_ABI}
            functionName="accept"
            args={[]}
            label={t.acceptButton}
            successLabel={t.acceptSent}
            failedLabel={t.txFailed}
            onDone={() => void refetch()}
          />
        </>
      ) : (
        <>
          <p>{t.noInviteForYou}</p>
          <TxButton
            address={modules.credentialManager}
            abi={CREDENTIAL_MANAGER_ABI}
            functionName="applyForCredential"
            args={[MEMBER_COURSE_ID, "0x"]}
            label={t.joinButton}
            successLabel={t.joinSent}
            failedLabel={t.txFailed}
          />
        </>
      )}
    </div>
  );
}
