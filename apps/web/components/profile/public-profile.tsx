"use client";

import { Check, Copy } from "lucide-react";
import Link from "next/link";
import type { Route } from "next";
import { useState } from "react";

import { useApiQuery } from "../../hooks/useApiQuery";
import { useWalletReputation } from "../../hooks/useWalletReputation";
import { addressExplorerUrl, getDefaultChainId } from "../../lib/chains/registry";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { getReputationI18n } from "../../lib/i18n-reputation";
import {
  communityDisplayName,
  formatFirstSeen,
  isWalletAddress,
  parseWalletReputation,
  type WalletReputationCommunity
} from "../../lib/profile/reputation";
import { SBT_KIND_ORDER, type WalletProfileDto, type WalletSbtDto } from "../../lib/profile/sbts";
import { formatAccuracy } from "../../lib/verifiers/reputation";

function shorten(address: string): string {
  return address.length > 15 ? `${address.slice(0, 8)}...${address.slice(-6)}` : address;
}

/**
 * Public, read-only profile of a wallet across communities (SHI-325). No wallet connection needed.
 * If the indexer fails or answers with an unexpected body the page says "unavailable"; it never
 * fabricates zeros.
 */
export function PublicProfile({ address }: { address: string }) {
  const t = getReputationI18n().profile;
  const valid = isWalletAddress(address);
  const reputation = useWalletReputation(valid ? address : "");
  const sbts = useApiQuery<WalletProfileDto>(["wallet-profile", address.toLowerCase()], `/wallets/${address.toLowerCase()}/sbts`, {
    staleTime: 15_000,
    retry: false,
    enabled: valid
  });
  const [copied, setCopied] = useState(false);

  if (!valid) {
    return (
      <p role="alert" className="text-sm text-red-700">
        {t.invalid}
      </p>
    );
  }

  const normalized = address.toLowerCase();
  const explorer = addressExplorerUrl(getDefaultChainId(), normalized);
  const parsed = reputation.data === undefined ? null : parseWalletReputation(reputation.data);
  const reputationUnavailable = reputation.isError || (reputation.data !== undefined && parsed === null);
  const sbtItems = sbts.data?.items ?? [];
  const sbtGroups = [...new Set(sbtItems.map((i) => i.communityId ?? 0))].map((communityId) => ({
    communityId,
    items: sbtItems.filter((i) => (i.communityId ?? 0) === communityId)
  }));

  async function copy() {
    try {
      await navigator.clipboard.writeText(normalized);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="space-y-6">
      <header className="card-tight space-y-1">
        <p className="text-xs text-muted-foreground">{t.address}</p>
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono text-sm" title={normalized}>
            {shorten(normalized)}
          </span>
          <button
            type="button"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-background text-muted-foreground hover:text-foreground"
            aria-label={copied ? t.copied : t.copy}
            title={copied ? t.copied : t.copy}
            onClick={() => void copy()}
          >
            {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
          </button>
          {explorer ? (
            <a className="text-sm underline" href={explorer} target="_blank" rel="noreferrer">
              {t.explorer}
            </a>
          ) : null}
        </div>
      </header>

      {reputation.isLoading ? <p className="text-sm text-muted-foreground">{t.loading}</p> : null}

      {reputationUnavailable ? (
        <div className="space-y-2">
          <p role="status" className="text-sm text-red-700">
            {t.unavailable}
          </p>
          <button type="button" className="btn-ghost text-sm" onClick={() => void reputation.refetch()}>
            {t.retry}
          </button>
        </div>
      ) : null}

      {reputationUnavailable && sbtItems.length > 0 ? (
        <section className="space-y-3" aria-label={t.sbtList}>
          <h2 className="text-xl font-semibold text-primary">{t.sbtList}</h2>
          {sbtGroups.map((group) => (
            <div key={group.communityId} className="card-tight space-y-1 text-sm">
              <h3 className="text-base font-semibold">
                <Link className="underline" href={`/communities/${group.communityId}` as Route}>
                  {t.community(group.communityId)}
                </Link>
              </h3>
              <SbtList items={group.items} />
            </div>
          ))}
        </section>
      ) : null}

      {parsed && parsed.communities.length === 0 ? <p className="text-sm text-muted-foreground">{t.empty}</p> : null}

      {parsed && parsed.communities.length > 0 ? (
        <section className="space-y-3" aria-label={t.communities}>
          <h2 className="text-xl font-semibold text-primary">{t.communities}</h2>
          <ul className="grid gap-4 md:grid-cols-2">
            {parsed.communities.map((community) => (
              <li key={community.communityId}>
                <CommunityCard
                  community={community}
                  sbtItems={sbts.data?.items?.filter((i) => i.communityId === community.communityId) ?? []}
                  sbtsFailed={sbts.isError}
                  sbtsLoading={sbts.isLoading}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="text-xs text-muted-foreground">{t.footer}</p>
    </div>
  );
}

function CommunityCard({
  community,
  sbtItems,
  sbtsFailed,
  sbtsLoading
}: {
  community: WalletReputationCommunity;
  sbtItems: WalletSbtDto[];
  sbtsFailed: boolean;
  sbtsLoading: boolean;
}) {
  const t = getReputationI18n().profile;
  const name = communityDisplayName(community, t.community);
  const countsText = SBT_KIND_ORDER.filter((k) => (community.counts[k] ?? 0) > 0)
    .map((k) => `${t.kinds[k]} ${community.counts[k]}`)
    .join(" · ");
  const v = community.verifier;
  const firstSeen = formatFirstSeen(community.firstSeenAt);

  return (
    <section className="card-tight space-y-3 text-sm" aria-label={name}>
      <div className="space-y-1">
        <h3 className="text-base font-semibold">
          <Link className="underline" href={`/communities/${community.communityId}` as Route}>
            {name}
          </Link>
        </h3>
        {firstSeen ? <p className="text-xs text-muted-foreground">{t.firstSeen(firstSeen)}</p> : null}
      </div>

      <dl className="space-y-2">
        <div>
          <dt className="text-xs uppercase text-muted-foreground">{t.sbts}</dt>
          <dd>{countsText || t.noSbts}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase text-muted-foreground">{t.workReputation}</dt>
          <dd>{community.reputationPoints === null ? t.workPending : t.points(community.reputationPoints)}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase text-muted-foreground">{t.verifierAccuracy}</dt>
          <dd>
            {v === null ? (
              t.notVerifier
            ) : v.votes === 0 ? (
              t.noResolvedVotes
            ) : (
              <>
                <span>{getReputationI18n().verifier.matchedOf(v.matches, v.votes)}</span>{" "}
                <strong>{formatAccuracy(v.accuracyBps)}</strong>
              </>
            )}
          </dd>
        </div>
      </dl>

      {sbtsFailed ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t.sbtListUnavailable}
        </p>
      ) : sbtsLoading ? (
        <p className="text-xs text-muted-foreground">{t.loading}</p>
      ) : sbtItems.length > 0 ? (
        <div className="space-y-1">
          <h4 className="text-xs uppercase text-muted-foreground">{t.sbtList}</h4>
          <SbtList items={sbtItems} />
        </div>
      ) : null}
    </section>
  );
}

function SbtList({ items }: { items: WalletSbtDto[] }) {
  const t = getReputationI18n().profile;
  return (
    <ul className="space-y-1">
      {items.map((sbt) => (
        <li key={`${sbt.kind}-${sbt.tokenId}`} className="flex flex-wrap items-center gap-2 text-xs">
          <span>
            {t.kinds[sbt.kind]} #{sbt.tokenId} — {t.sbtStatus[sbt.status]}
          </span>
          {sbt.txHash ? (
            <a className="underline" href={txExplorerUrl(getDefaultChainId(), sbt.txHash)} target="_blank" rel="noreferrer">
              {t.mintTx}
            </a>
          ) : (
            <span className="text-muted-foreground">{t.noMintTx}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
