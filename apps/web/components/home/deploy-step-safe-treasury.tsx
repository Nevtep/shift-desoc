"use client";

import type { AppLocale } from "../../lib/i18n";
import { getDeploySafeI18n } from "../../lib/i18n-deploy-safe";
import { safeWalletUrl } from "../../lib/treasury/safe-wallet-link";
import type { StepStatus } from "../../lib/deploy/types";

export type SafeTreasuryInfo = {
  chainId: number;
  safe?: `0x${string}`;
  guard?: `0x${string}`;
  /** Set only when an EOA treasury was explicitly accepted (`allowEoaTreasury`): staging, never launchable (SHI-303). */
  eoaTreasury?: string | null;
};

/** SHI-247 S8 / SHI-245 S9 / SHI-303: what the PROVISION_TREASURY_SAFE step shows the admin. */
export function DeploySafeTreasuryPanel({
  chainId,
  status,
  safe,
  guard,
  eoaTreasury,
  locale,
}: SafeTreasuryInfo & { status: StepStatus; locale?: AppLocale }) {
  const t = getDeploySafeI18n(locale);

  if (eoaTreasury) {
    return (
      <section className="w-full space-y-2 rounded-lg border border-border bg-background/80 p-3 text-sm" aria-label={t.eoaTitle}>
        <h3 className="font-semibold">{t.eoaTitle}</h3>
        <p className="font-medium text-destructive">{t.eoaStaging}</p>
        <p className="text-xs text-muted-foreground">{t.eoaBody}</p>
        <p className="text-xs text-muted-foreground">{t.eoaLabel}</p>
        <p className="break-all font-mono text-xs">{eoaTreasury}</p>
      </section>
    );
  }

  const statusKey = status === "succeeded" || status === "running" || status === "failed" ? status : "pending";
  const href = safe ? safeWalletUrl(chainId, safe) : null;

  return (
    <section className="w-full space-y-2 rounded-lg border border-border bg-background/80 p-3 text-sm" aria-label={t.title}>
      <h3 className="font-semibold">{t.title}</h3>
      <label className="block space-y-1">
        <span className="text-xs text-muted-foreground">{t.safeField}</span>
        <input
          readOnly
          value={safe ?? ""}
          placeholder="0x…"
          className="w-full rounded border border-border bg-muted/40 px-2 py-1.5 font-mono text-xs"
        />
      </label>
      <p className="text-xs text-muted-foreground">{t.status[statusKey]}</p>
      {guard ? (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">{t.guardLabel}</p>
          <p className="break-all font-mono text-xs">{guard}</p>
        </div>
      ) : null}
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline underline-offset-2">
          {t.safeLink}
        </a>
      ) : null}
      <p role="note" className="rounded border border-amber-500/60 bg-amber-100/60 p-2 text-xs text-amber-900">
        <strong>{t.warningLead}</strong> {t.hygiene}
      </p>
    </section>
  );
}
