"use client";

import { useState } from "react";

import { addressExplorerUrl, txExplorerUrl } from "../../lib/chains/registry";
import type { AppLocale } from "../../lib/i18n";
import { formatCapBps } from "../../lib/economy/treasury";
import { fillTemplate, getTreasuryI18n } from "../../lib/i18n-economy-treasury";
import type { ActivityItem, TreasuryBalance, TreasuryWindowUsage } from "../../lib/economy/treasury";
import { deriveCustodyAlerts, type CustodyFacts } from "../../lib/treasury/custody";
import { formatCountdown } from "../../lib/treasury/emergency";
import { formatAmount, formatTimestamp, shortAddress } from "../../lib/treasury/format";
import { deriveIndexedWindowState } from "../../lib/treasury/limits";

type Tr = ReturnType<typeof getTreasuryI18n>;

function sameAddress(a: string | null | undefined, b: string | null | undefined) {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

function AddressValue({ address, chainId, t }: { address: string; chainId: number; t: Tr }) {
  const [copied, setCopied] = useState(false);
  const url = addressExplorerUrl(chainId, address);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <code className="break-all text-xs">{address}</code>
      <button
        type="button"
        className="underline text-xs"
        onClick={() => {
          void navigator.clipboard?.writeText(address);
          setCopied(true);
        }}
      >
        {copied ? t.copied : t.copy}
      </button>
      {url ? (
        <a className="underline text-xs" href={url} target="_blank" rel="noreferrer">
          {t.viewExplorer}
        </a>
      ) : null}
    </span>
  );
}

function Alert({ children }: { children: React.ReactNode }) {
  // The prefix keeps the warning readable without colour; role="alert" announces it.
  return (
    <li role="alert" className="rounded-md border border-current px-3 py-2 text-sm">
      <span aria-hidden="true">⚠ </span>
      {children}
    </li>
  );
}

export function CustodySection({
  safe,
  facts,
  loading,
  failed,
  chainId,
  locale,
}: {
  safe: string | null;
  facts: CustodyFacts | null;
  loading: boolean;
  failed: boolean;
  chainId: number;
  locale?: AppLocale;
}) {
  const t = getTreasuryI18n(locale);
  const c = t.custody;
  if (!safe) {
    return (
      <section className="card-tight space-y-2 text-sm" aria-labelledby="treasury-custody">
        <h2 id="treasury-custody" className="text-base font-semibold">{c.title}</h2>
        <p>{c.noSafe}</p>
      </section>
    );
  }
  const alerts = facts ? deriveCustodyAlerts(facts) : [];
  const slot = (value: string | null) => (value === null ? t.unknown : /^0x0{40}$/i.test(value) ? c.notInstalled : null);
  return (
    <section className="card-tight space-y-3 text-sm" aria-labelledby="treasury-custody">
      <h2 id="treasury-custody" className="text-base font-semibold">{c.title}</h2>
      {loading ? <p>{t.loading}</p> : null}
      {failed ? <p role="alert">{c.alerts.unreadable}</p> : null}
      {alerts.length > 0 ? (
        <ul className="space-y-2" aria-label={c.alertsTitle} data-testid="custody-alerts">
          {alerts.map((a) => (
            <Alert key={a}>{c.alerts[a]}</Alert>
          ))}
        </ul>
      ) : null}
      <dl className="grid gap-2 sm:grid-cols-[14rem_1fr]">
        <dt className="font-medium">{c.safe}</dt>
        <dd><AddressValue address={safe} chainId={chainId} t={t} /></dd>
        <dt className="font-medium">{c.owners}</dt>
        <dd data-testid="custody-owners">
          {facts?.owners ? (
            <ul>
              {facts.owners.map((o) => (
                <li key={o}>
                  <code className="break-all text-xs">{o}</code>
                  {sameAddress(o, facts.timelock) ? ` (${c.ownerTimelock})` : ""}
                </li>
              ))}
            </ul>
          ) : (
            t.unknown
          )}
        </dd>
        <dt className="font-medium">{c.threshold}</dt>
        <dd data-testid="custody-threshold">{facts?.threshold ?? t.unknown}</dd>
        <dt className="font-medium">{c.txGuard}</dt>
        <dd data-testid="custody-tx-guard">
          {facts ? slot(facts.txGuard) ?? `${c.installed}: ${shortAddress(facts.txGuard as string)}` : t.unknown}
        </dd>
        <dt className="font-medium">{c.moduleGuard}</dt>
        <dd data-testid="custody-module-guard">
          {facts ? slot(facts.moduleGuard) ?? `${c.installed}: ${shortAddress(facts.moduleGuard as string)}` : t.unknown}
        </dd>
        <dt className="font-medium">{c.policyGuard}</dt>
        <dd>{facts?.policyGuard ? <code className="break-all text-xs">{facts.policyGuard}</code> : t.unknown}</dd>
        <dt className="font-medium">{c.modules}</dt>
        <dd data-testid="custody-modules">
          {facts?.modules ? (facts.modules.length === 0 ? c.noModules : facts.modules.map((m) => <code key={m} className="mr-2 break-all text-xs">{m}</code>)) : t.unknown}
        </dd>
      </dl>
      <p className="text-xs text-muted-foreground">{c.readOnChain}</p>
    </section>
  );
}

export function BalancesSection({
  balances,
  communityToken,
  loading,
  unavailable,
  locale,
}: {
  balances: TreasuryBalance[] | null;
  communityToken?: string | null;
  loading: boolean;
  unavailable: boolean;
  locale?: AppLocale;
}) {
  const t = getTreasuryI18n(locale);
  const b = t.balances;
  return (
    <section className="card-tight space-y-2 text-sm" aria-labelledby="treasury-balances">
      <h2 id="treasury-balances" className="text-base font-semibold">{b.title}</h2>
      {loading ? <p>{t.loading}</p> : null}
      {unavailable ? <p role="alert">{b.readFailed}</p> : null}
      {!loading && !unavailable && balances && balances.length === 0 ? <p>{b.empty}</p> : null}
      {balances && balances.length > 0 ? (
        <table className="w-full text-left">
          <thead>
            <tr>
              <th scope="col">{b.token}</th>
              <th scope="col">{b.balance}</th>
            </tr>
          </thead>
          <tbody>
            {balances.map((row) => (
              <tr key={row.token}>
                <td>
                  {row.symbol ?? shortAddress(row.token)}
                  {sameAddress(row.token, communityToken) ? ` (${b.communityToken})` : ""}
                </td>
                <td>{row.balance === null ? t.unknown : formatAmount(row.balance, row.decimals, null)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <p className="text-xs text-muted-foreground">{b.note}</p>
    </section>
  );
}

export type LimitsSectionProps = {
  /** "off" => the first-class "No spend limit configured (default)" state. */
  limits: "off" | TreasuryWindowUsage[] | null;
  /** Per-token symbols/decimals for display. */
  balances?: TreasuryBalance[] | null;
  paused: boolean | null;
  pausedUntil: number | null;
  now: number;
  unavailable: boolean;
  locale?: AppLocale;
};

export function LimitsSection({ limits, balances, paused, pausedUntil, now, unavailable, locale = "en" }: LimitsSectionProps) {
  const t = getTreasuryI18n(locale);
  const l = t.limits;
  const meta = (token: string) => balances?.find((b) => sameAddress(b.token, token));
  return (
    <section className="card-tight space-y-3 text-sm" aria-labelledby="treasury-limits">
      <h2 id="treasury-limits" className="text-base font-semibold">{l.title}</h2>
      {paused && pausedUntil ? (
        <p role="alert" className="rounded-md border border-current px-3 py-2" data-testid="paused-banner">
          <span aria-hidden="true">⏸ </span>
          {fillTemplate(l.pausedBanner, { until: formatTimestamp(pausedUntil, locale) })} ({fillTemplate(t.activity.countdown, { time: formatCountdown(pausedUntil - now) })})
        </p>
      ) : null}
      {unavailable || limits === null ? <p>{t.unavailable}</p> : null}
      {limits === "off" || (Array.isArray(limits) && limits.length === 0) ? (
        <div data-testid="limits-off">
          <p className="font-medium">{l.off}</p>
          <p className="text-muted-foreground">{l.offHelp}</p>
        </div>
      ) : null}
      {Array.isArray(limits) && limits.length > 0 ? (
        <ul className="space-y-3">
          {limits.map((u) => {
            const m = meta(u.token);
            const label = m?.symbol ?? shortAddress(u.token);
            const perTxBps = u.capBps !== null && u.capBps > 0 ? u.capBps : null;
            const perTx = perTxBps !== null ? <p>{fillTemplate(l.perTxCap, { percent: formatCapBps(String(perTxBps)) })}</p> : null;
            // windowActive=false means the window is off, whatever the indexer kept from past usage.
            if (!u.windowActive) {
              return (
                <li key={u.token} className="space-y-1" data-testid={`limit-${u.token}`}>
                  <strong>{label}</strong>
                  {perTx ?? <>: {l.limitOff}</>}
                </li>
              );
            }
            if (u.windowCap === null && u.windowSpent === null) {
              return (
                <li key={u.token} className="space-y-1" data-testid={`limit-${u.token}`}>
                  <strong>{label}</strong>: {l.notStarted}
                  {perTx}
                </li>
              );
            }
            const state = deriveIndexedWindowState(u.windowSpent, u.windowCap);
            if (state.kind !== "active") {
              return (
                <li key={u.token} className="space-y-1" data-testid={`limit-${u.token}`}>
                  <strong>{label}</strong>: {t.unavailable}
                  {perTx}
                </li>
              );
            }
            return (
              <li key={u.token} className="space-y-1" data-testid={`limit-${u.token}`}>
                <strong>{label}</strong>
                {perTx}
                <p>
                  {l.spent}: {formatAmount(state.spent, m?.decimals ?? null, null)} / {l.cap}: {formatAmount(state.cap, m?.decimals ?? null, null)} ({state.percentUsed}%)
                </p>
                <progress className="w-full" max={100} value={state.percentUsed} aria-label={fillTemplate(l.progress, { token: label, percent: state.percentUsed })} />
                {state.remaining !== null ? <p>{l.remaining}: {formatAmount(state.remaining, m?.decimals ?? null, null)}</p> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

export function ActivitySection({
  items,
  balances,
  loading,
  unavailable,
  chainId,
  now,
  locale,
  onLoadMore,
}: {
  items: ActivityItem[] | null;
  /** Token decimals/symbols known from the balances; an amount of an unknown token is shown in raw base units. */
  balances?: TreasuryBalance[] | null;
  loading: boolean;
  unavailable: boolean;
  chainId: number;
  now: number;
  locale?: AppLocale;
  onLoadMore?: (() => void) | null;
}) {
  const loc: AppLocale = locale ?? "en";
  const t = getTreasuryI18n(loc);
  const a = t.activity;
  const meta = (token: string | null) => (token ? balances?.find((b) => b.token.toLowerCase() === token.toLowerCase()) : undefined);
  return (
    <section className="card-tight space-y-2 text-sm" aria-labelledby="treasury-activity">
      <h2 id="treasury-activity" className="text-base font-semibold">{a.title}</h2>
      {loading ? <p>{t.loading}</p> : null}
      {unavailable ? <p role="alert">{t.indexerUnavailable}</p> : null}
      {!loading && !unavailable && items && items.length === 0 ? <p>{a.empty}</p> : null}
      {items && items.length > 0 ? (
        <ul className="space-y-1">
          {items.map((i) => {
            const url = i.txHash ? txExplorerUrl(chainId, i.txHash) : undefined;
            return (
              <li key={i.id} data-testid={`activity-${i.id}`}>
                <strong>{a.kinds[i.kind]}</strong>
                {i.at ? ` · ${formatTimestamp(i.at, loc)}` : ""}
                {i.amount !== null ? ` · ${formatAmount(i.amount, meta(i.token)?.decimals ?? null, meta(i.token)?.symbol ?? null)}` : ""}
                {i.token ? ` · ${shortAddress(i.token)}` : ""}
                {i.counterparty ? ` · ${shortAddress(i.counterparty)}` : ""}
                {i.label ? ` · ${i.label}` : ""}
                {i.status ? ` · ${i.status}` : ""}
                {i.eta ? ` · ${a.eta} ${formatTimestamp(i.eta, loc)} (${i.eta > now ? fillTemplate(a.countdown, { time: formatCountdown(i.eta - now) }) : a.due})` : ""}
                {url ? (
                  <>
                    {" · "}
                    <a className="underline" href={url} target="_blank" rel="noreferrer">
                      {t.viewExplorer}
                    </a>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {onLoadMore ? (
        <button type="button" className="btn-secondary" onClick={onLoadMore}>
          {a.loadMore}
        </button>
      ) : null}
    </section>
  );
}
