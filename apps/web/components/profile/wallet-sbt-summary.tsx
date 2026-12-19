"use client";

import Link from "next/link";
import type { Route } from "next";

import { useApiQuery } from "../../hooks/useApiQuery";
import { getSbtProfileI18n } from "../../lib/i18n-sbt-profile";
import { SBT_KIND_ORDER, type WalletProfileDto } from "../../lib/profile/sbts";

/** The connected wallet's SBTs and points per community, linking to each community's typed list. */
export function WalletSbtSummary({ address }: { address: string }) {
  const t = getSbtProfileI18n();
  const query = useApiQuery<WalletProfileDto>(["wallet-profile", address.toLowerCase()], `/wallets/${address.toLowerCase()}/sbts`, {
    staleTime: 15_000,
    retry: false,
    enabled: /^0x[0-9a-fA-F]{40}$/.test(address)
  });

  return (
    <section className="space-y-3" aria-label="wallet-sbt-summary">
      <h2 className="text-xl font-semibold text-primary">{t.walletTitle}</h2>
      {query.isLoading ? <p className="text-sm text-muted-foreground">{t.loading}</p> : null}
      {query.isError ? <p role="status" className="text-sm text-red-700">{t.indexerError}</p> : null}
      {query.data && query.data.communities.length === 0 ? <p className="text-sm text-muted-foreground">{t.walletEmpty}</p> : null}
      <ul className="grid gap-3 md:grid-cols-2">
        {(query.data?.communities ?? []).map((c) => (
          <li key={c.communityId} data-testid={`wallet-sbt-community-${c.communityId}`} className="card-tight space-y-2 text-sm">
            <p className="font-medium">{t.community} #{c.communityId}</p>
            <p className="text-muted-foreground">
              {SBT_KIND_ORDER.filter((k) => (c.counts[k] ?? 0) > 0)
                .map((k) => `${t.kinds[k]} ${c.counts[k]}`)
                .join(" · ") || "—"}
              {` · ${t.points} ${c.totalPoints}`}
            </p>
            <Link className="text-xs underline" href={`/communities/${c.communityId}/members/${query.data?.address ?? address}` as Route}>
              {t.openProfile}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
