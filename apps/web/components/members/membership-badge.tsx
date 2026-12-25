"use client";

import { useAccount, useChainId } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useIsMember } from "../../hooks/useMembers";
import { getMembersI18n } from "../../lib/i18n-members";

/** Shows whether the connected wallet is a member (CredentialManager.isMember); renders nothing without a wallet. */
export function MembershipBadge({ communityId }: { communityId: number }) {
  const t = getMembersI18n();
  const chainId = useChainId();
  const account = useAccount();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { isMember } = useIsMember(modules?.credentialManager, account.address);

  if (account.status !== "connected" || !modules?.credentialManager) return null;
  const text = isMember === null ? t.badgeChecking : isMember ? t.badgeMember : t.badgeNotMember;
  const tone = isMember ? "border-emerald-500/40 text-emerald-700" : "border-border text-muted-foreground";
  return (
    <span data-testid="membership-badge" className={`inline-flex rounded-full border px-3 py-1 text-xs font-semibold ${tone}`}>
      {text}
    </span>
  );
}
