"use client";

import { useEffect, useMemo, useState } from "react";
import type { Address } from "viem";
import { useChainId } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useTreasury } from "../../hooks/useTreasury";
import { useTreasuryActivity } from "../../hooks/useTreasuryActivity";
import { useTreasuryCustody } from "../../hooks/useTreasuryCustody";
import type { ActivityItem, TreasurySummary } from "../../lib/economy/treasury";
import type { AppLocale } from "../../lib/i18n";
import { getClientLocale } from "../../lib/i18n";
import { mergeActivityPages } from "../../lib/treasury/activity-pages";
import type { CustodyFacts } from "../../lib/treasury/custody";
import { ActivitySection, BalancesSection, CustodySection, LimitsSection } from "./treasury-sections";

type Async<T> = { data: T | null; loading: boolean; failed: boolean };

export type TreasuryOverviewViewProps = {
  locale: AppLocale;
  chainId: number;
  now: number;
  safe: string | null;
  communityToken: string | null;
  summary: Async<TreasurySummary>;
  custody: Async<CustodyFacts>;
  activity: { items: ActivityItem[] | null; loading: boolean; failed: boolean; onLoadMore: (() => void) | null };
};

/** Custody / Balances / Limits / Activity (SHI-247 S6). Pure: all data arrives through props. */
export function TreasuryOverviewView(props: TreasuryOverviewViewProps) {
  const { summary, custody, activity, now, locale } = props;
  // Custody facts are read on chain; the indexer only fills in what the chain read cannot (history, balances).
  const paused = custody.data?.paused ?? summary.data?.paused ?? null;
  const pausedUntil = custody.data?.pausedUntil ?? summary.data?.pausedUntil ?? null;
  return (
    <div className="space-y-6">
      <CustodySection safe={props.safe} facts={custody.data} loading={custody.loading} failed={custody.failed} chainId={props.chainId} locale={locale} />
      <BalancesSection
        balances={summary.data?.balances ?? null}
        communityToken={props.communityToken}
        loading={summary.loading}
        unavailable={summary.failed || (!summary.loading && summary.data !== null && summary.data.balances === null)}
        locale={locale}
      />
      <LimitsSection
        limits={summary.data?.limits ?? null}
        balances={summary.data?.balances ?? null}
        paused={paused}
        pausedUntil={pausedUntil}
        now={now}
        unavailable={summary.failed}
        locale={locale}
      />
      <ActivitySection items={activity.items} balances={summary.data?.balances ?? null} loading={activity.loading} unavailable={activity.failed} chainId={props.chainId} now={now} locale={locale} onLoadMore={activity.onLoadMore} />
    </div>
  );
}

function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

const isAddress = (v?: string | null): v is Address => !!v && /^0x[0-9a-fA-F]{40}$/.test(v) && !/^0x0{40}$/i.test(v);

export function TreasuryOverview({ communityId, locale }: { communityId: number; locale?: AppLocale }) {
  const chainId = useChainId();
  const now = useNow();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const summary = useTreasury(communityId);
  const [offset, setOffset] = useState(0);
  const activity = useTreasuryActivity(communityId, offset);
  // Pages accumulate: loading the next page never blanks the list, and overlapping ids are dropped.
  const [pages, setPages] = useState<Record<number, ActivityItem[]>>({});

  // The module registry is the on-chain source of the Safe; the indexer value is only a fallback label.
  const safe = (isAddress(modules?.treasuryVault) ? modules?.treasuryVault : isAddress(summary.data?.safe) ? summary.data?.safe : undefined) as Address | undefined;
  const adapter = isAddress(modules?.treasuryAdapter) ? modules?.treasuryAdapter : undefined;
  const custody = useTreasuryCustody({ safe, adapter });

  useEffect(() => {
    setPages({});
    setOffset(0);
  }, [communityId]);
  useEffect(() => {
    const data = activity.data;
    if (data) setPages((prev) => ({ ...prev, [offset]: data.items }));
  }, [activity.data, offset]);
  const items = useMemo(() => mergeActivityPages(pages), [pages]);
  const nextOffset = activity.data?.nextOffset ?? null;

  return (
    <TreasuryOverviewView
      locale={locale ?? getClientLocale()}
      chainId={chainId}
      now={now}
      safe={safe ?? null}
      communityToken={modules?.communityToken ?? null}
      summary={{ data: summary.data, loading: summary.isLoading, failed: summary.isError }}
      custody={{ data: custody.data, loading: custody.isLoading, failed: custody.isError }}
      activity={{
        items,
        loading: activity.isLoading && items === null,
        failed: activity.isError,
        onLoadMore: nextOffset !== null
          ? () => setOffset(nextOffset)
          : null,
      }}
    />
  );
}
