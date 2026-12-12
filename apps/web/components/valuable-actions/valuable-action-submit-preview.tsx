"use client";

import type { ValuableActionFormValue } from "./valuable-action-form";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";

type Props = {
  payload: ValuableActionFormValue;
};

export function ValuableActionSubmitPreview({ payload }: Props) {
  const t = getEngagementsUiI18n().valuableActions.preview;
  const requiredEvidenceCount = payload.evidenceRequirements
    .split("\n")
    .map((entry) => entry.trim())
    .filter(Boolean).length;

  return (
    <section className="card space-y-2 p-3" aria-label="valuable-action-submit-preview">
      <h3 className="text-sm font-semibold">{t.title}</h3>
      <p className="text-xs text-muted-foreground">{t.titleLabel}: {payload.title || "-"}</p>
      <p className="text-xs text-muted-foreground">{t.metadataCid}: {payload.metadataCid || "-"}</p>
      <p className="text-xs text-muted-foreground">{t.ruleSummary}: {payload.ruleSummary || "-"}</p>
      <p className="text-xs text-muted-foreground">{t.evidenceSummary}: {payload.evidenceSummary || "-"}</p>
      <p className="text-xs text-muted-foreground">{t.requiredItems}: {requiredEvidenceCount}</p>
      <p className="text-xs text-muted-foreground">{t.category}: {payload.category}</p>
      <p className="text-xs text-muted-foreground">{t.verifierPolicy}: {payload.verifierPolicy}</p>
      <p className="text-xs text-muted-foreground">{t.panel}: {payload.jurorsMin} {t.of} {payload.panelSize}</p>
      <p className="text-xs text-muted-foreground">{t.verifyWindow}: {payload.verifyWindow}s</p>
      <p className="text-xs text-muted-foreground">{t.cooldown}: {payload.cooldownPeriod}s</p>
      <p className="text-xs text-muted-foreground">{t.membershipReward}: {payload.membershipTokenReward}</p>
      <p className="text-xs text-muted-foreground">{t.communityReward}: {payload.communityTokenReward}</p>
      <p className="text-xs text-muted-foreground">{t.revocable}: {payload.revocable ? t.yes : t.no}</p>
      <p className="text-xs text-muted-foreground">{t.proposalThreshold}: {payload.proposalThreshold || "0"}</p>
    </section>
  );
}
