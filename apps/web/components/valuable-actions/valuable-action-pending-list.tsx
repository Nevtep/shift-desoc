"use client";

import Link from "next/link";

import { describePending, type PendingValuableAction } from "../../lib/valuable-actions/pending";
import { buildValuableActionProposalHref } from "../../lib/valuable-actions/governance";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";

type Props = {
  communityId: number;
  items: PendingValuableAction[];
  isLoading: boolean;
  nowSeconds: number;
  account?: string;
  cancellingId: number | null;
  statusMessage: string | null;
  errorMessage: string | null;
  onCancel: (actionId: number) => void;
};

function shorten(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function ValuableActionPendingList({
  communityId,
  items,
  isLoading,
  nowSeconds,
  account,
  cancellingId,
  statusMessage,
  errorMessage,
  onCancel,
}: Props) {
  const t = getEngagementsUiI18n().valuableActions.pending;

  return (
    <section className="space-y-3" aria-label="valuable-action-pending-list">
      <h3 className="text-lg font-semibold">{t.title}</h3>
      {isLoading ? <p className="text-sm text-muted-foreground">{t.loading}</p> : null}
      {!isLoading && items.length === 0 ? <p className="text-sm text-muted-foreground">{t.empty}</p> : null}
      <ul className="space-y-2">
        {items.map((item) => {
          const state = describePending(item, nowSeconds, account);
          const isYou = Boolean(account && item.proposer && item.proposer.toLowerCase() === account.toLowerCase());
          return (
            <li key={item.actionId} className="card space-y-1 p-3" data-testid={`pending-action-${item.actionId}`}>
              <p className="font-medium">
                #{item.actionId} · {item.title}
              </p>
              <p className="text-xs text-muted-foreground">
                {t.proposer}: {item.proposer ? `${shorten(item.proposer)}${isYou ? ` (${t.you})` : ""}` : t.authority}
              </p>
              <p className="text-xs text-muted-foreground">
                {item.expiresAt === 0
                  ? t.noExpiry
                  : state.expired
                    ? t.expired
                    : t.expires(new Date(item.expiresAt * 1000).toISOString())}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {!state.expired ? (
                  <Link
                    className="btn-outline"
                    href={buildValuableActionProposalHref({
                      communityId,
                      operation: "activate",
                      actionId: item.actionId,
                      nextActive: true,
                    })}
                  >
                    {t.proposeActivation}
                  </Link>
                ) : null}
                {state.canCancel ? (
                  <button
                    type="button"
                    className="btn-outline"
                    disabled={cancellingId === item.actionId}
                    onClick={() => onCancel(item.actionId)}
                  >
                    {cancellingId === item.actionId ? t.cancelling : t.cancel}
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {statusMessage ? <p className="text-xs text-emerald-600">{statusMessage}</p> : null}
      {errorMessage ? <p className="text-xs text-destructive">{errorMessage}</p> : null}
    </section>
  );
}
