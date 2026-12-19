"use client";

import { useState } from "react";
import { useAccount, useChainId } from "wagmi";
import type { Abi } from "viem";

import membershipInvitesArtifact from "../../abis/MembershipInvites.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useInvites, useIsMember, useMembershipInvitesAddress } from "../../hooks/useMembers";
import { getMembersI18n } from "../../lib/i18n-members";
import { buildJoinLink, effectiveInviteStatus, shortAddress } from "../../lib/members/members";
import { TxButton } from "./tx-button";

const INVITES_ABI = membershipInvitesArtifact.abi as Abi;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export function InvitationsPanel({ communityId }: { communityId: number }) {
  const t = getMembersI18n();
  const chainId = useChainId();
  const account = useAccount();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { address: invitesAddress } = useMembershipInvitesAddress(communityId);
  const { isMember } = useIsMember(modules?.credentialManager, account.address);
  const { invites, isLoading, isError, refetch } = useInvites(communityId);
  const [invitee, setInvitee] = useState("");
  const now = Math.floor(Date.now() / 1000);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const link = buildJoinLink(communityId, origin);

  return (
    <div className="space-y-6">
      {!invitesAddress ? <p role="alert">{t.invitesMissing}</p> : null}

      <section className="card-tight space-y-3">
        <h2 className="text-lg font-semibold">{t.inviteTitle}</h2>
        {isMember === false ? <p>{t.inviteOnlyMembers}</p> : null}
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t.inviteeLabel}</span>
          <input
            className="w-full rounded-md border px-2 py-1 font-mono"
            value={invitee}
            placeholder="0x…"
            onChange={(e) => setInvitee(e.target.value.trim())}
          />
        </label>
        <TxButton
          address={invitesAddress}
          abi={INVITES_ABI}
          functionName="invite"
          args={[invitee]}
          label={t.inviteButton}
          successLabel={t.inviteSent}
          failedLabel={t.txFailed}
          disabled={!ADDRESS_RE.test(invitee) || account.status !== "connected" || isMember === false}
          onDone={() => void refetch()}
        />
        <p className="text-xs text-muted-foreground">
          {t.joinLinkLabel}: <span className="font-mono break-all">{link}</span>{" "}
          <button className="underline" onClick={() => void navigator.clipboard?.writeText(link)}>
            {t.copyLink}
          </button>
        </p>
      </section>

      <section className="card-tight overflow-x-auto">
        <h2 className="mb-2 text-lg font-semibold">{t.invitesList}</h2>
        {isLoading ? <p>{t.loading}</p> : null}
        {isError ? <p role="alert">{t.indexerError}</p> : null}
        {!isLoading && !isError && invites.length === 0 ? <p>{t.noInvites}</p> : null}
        {invites.length > 0 ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left">
                <th>{t.colAccount}</th>
                <th>{t.colInviter}</th>
                <th>{t.colStatus}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {invites.map((invite) => {
                const status = effectiveInviteStatus(invite, now);
                const label = {
                  open: t.statusOpen,
                  expired: t.statusExpired,
                  accepted: t.statusAccepted,
                  cancelled: t.statusCancelled,
                }[status];
                const mine = invite.inviter.toLowerCase() === account.address?.toLowerCase();
                return (
                  <tr key={invite.id} data-testid="invite-row">
                    <td className="py-1 font-mono">{shortAddress(invite.invitee)}</td>
                    <td className="font-mono">{shortAddress(invite.inviter)}</td>
                    <td>{label}</td>
                    <td>
                      {status === "open" && mine ? (
                        <TxButton
                          address={invitesAddress}
                          abi={INVITES_ABI}
                          functionName="cancelInvite"
                          args={[invite.invitee]}
                          label={t.inviteCancel}
                          successLabel={t.inviteCancelled}
                          failedLabel={t.txFailed}
                          className="btn-ghost"
                          onDone={() => void refetch()}
                        />
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : null}
      </section>
    </div>
  );
}
