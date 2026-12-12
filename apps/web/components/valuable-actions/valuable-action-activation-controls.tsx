"use client";

import Link from "next/link";

import type { ValuableActionAuthorityMode } from "../../lib/community-overview/types";
import { buildValuableActionProposalHref } from "../../lib/valuable-actions/governance";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";

type Props = {
  communityId: number;
  actionId?: number;
  isActive: boolean;
  mode: ValuableActionAuthorityMode;
  onToggle: () => void;
};

export function ValuableActionActivationControls({ communityId, actionId, isActive, mode, onToggle }: Props) {
  const t = getEngagementsUiI18n().valuableActions.activation;
  const disabled = mode !== "direct_write";
  const label = isActive ? t.deactivate : t.activate;

  return (
    <div className="space-y-2" aria-label="valuable-action-activation-controls">
      <p className="text-xs text-muted-foreground">
        {t.description}
      </p>
      {mode !== "direct_write" ? (
        <p className="text-xs text-muted-foreground">
          {t.needsProposal}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
      <button type="button" className="btn-outline" disabled={disabled} onClick={onToggle}>
        {label}
      </button>
      <span className="text-xs text-muted-foreground">{t.mode}: {mode}</span>
      </div>
      {mode !== "direct_write" && typeof actionId === "number" ? (
        <Link
          className="text-xs text-primary underline"
          href={buildValuableActionProposalHref({
            communityId,
            operation: isActive ? "deactivate" : "activate",
            actionId,
            nextActive: !isActive,
          })}
        >
          {isActive ? t.createDeactivationProposal : t.createActivationProposal}
        </Link>
      ) : null}
    </div>
  );
}
