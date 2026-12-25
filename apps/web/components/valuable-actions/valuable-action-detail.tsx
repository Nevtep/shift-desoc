"use client";

import Link from "next/link";

import type { ValuableActionDto } from "../../lib/graphql/queries";
import { buildValuableActionProposalHref } from "../../lib/valuable-actions/governance";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";

type Props = {
  communityId: number;
  action: ValuableActionDto | null;
};

export function ValuableActionDetail({ communityId, action }: Props) {
  const va = getEngagementsUiI18n().valuableActions;
  const t = va.detail;
  if (!action) {
    return (
      <section className="space-y-2" aria-label="valuable-action-detail-empty">
        <p className="text-sm text-muted-foreground">{t.selectHint}</p>
        <p className="text-xs text-muted-foreground">{t.afterSelect}</p>
      </section>
    );
  }

  return (
    <article className="card space-y-3 p-4" aria-label="valuable-action-detail">
      <header>
        <h2 className="text-lg font-semibold">{action.title}</h2>
        <p className="text-xs text-muted-foreground">{va.actionN(action.actionId)}</p>
      </header>
      <dl className="grid gap-2 text-sm md:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">{t.status}</dt>
          <dd>{action.isActive ? va.active : va.inactive}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t.evidenceSpecCid}</dt>
          <dd>{action.evidenceSpecCid || "-"}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t.updatedBlock}</dt>
          <dd>{action.lifecycle.updatedAtBlock}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t.lastEvent}</dt>
          <dd>{action.lifecycle.lastEventName}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap gap-2">
        <Link
          className="btn-outline"
          href={buildValuableActionProposalHref({
            communityId,
            operation: action.isActive ? "deactivate" : "activate",
            actionId: action.actionId,
            nextActive: !action.isActive,
          })}
        >
          {action.isActive ? t.proposeDeactivation : t.proposeActivation}
        </Link>
      </div>
    </article>
  );
}
