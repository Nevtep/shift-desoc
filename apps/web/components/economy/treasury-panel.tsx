"use client";

import Link from "next/link";
import type { Route } from "next";
import type { Abi } from "viem";
import { useChainId } from "wagmi";

import treasuryAdapterArtifact from "../../abis/TreasuryAdapter.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useTreasuryPolicy } from "../../hooks/useTreasuryPolicy";
import { parseCapBps, type PolicyEntryDto } from "../../lib/economy/treasury";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { getTreasuryI18n } from "../../lib/i18n-economy-treasury";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";
import { TreasuryOverview } from "../treasury/treasury-overview";
import { TreasurySpendSection } from "../treasury/treasury-spend-section";

const ADAPTER_ABI = treasuryAdapterArtifact.abi as Abi;

type Tr = ReturnType<typeof getTreasuryI18n>;

function PolicyList({ title, entries, fmt, t }: { title: string; entries: PolicyEntryDto[]; fmt?: (e: PolicyEntryDto) => string; t: Tr }) {
  return (
    <section className="card-tight text-sm">
      <h3 className="font-semibold">{title}</h3>
      {entries.length === 0 ? <p>{t.none}</p> : null}
      <ul>
        {entries.map((e) => (
          <li key={e.selector ? `${e.target}:${e.selector}` : e.target}>
            <code className="break-all text-xs">{e.target}</code>{e.selector ? <code className="text-xs"> {e.selector}</code> : null} — {fmt ? fmt(e) : e.enabled ? t.enabled : t.disabled}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function TreasuryPanel({ communityId }: { communityId: number }) {
  const t = getTreasuryI18n();
  const c = getEconomyI18n().common;
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const policy = useTreasuryPolicy(communityId);

  const labelsFor = (title: string): ModuleCallFormLabels => ({
    title,
    submitDirect: t.submit,
    submitGovernance: t.submitGov,
    authorityVerified: c.authorityVerified,
    authorityGovernance: c.authorityGovernance,
    authorityChecking: c.authorityChecking,
    walletDisconnected: c.walletDisconnected,
    moduleMissing: c.moduleMissing,
    success: c.success,
    draftSaved: c.draftSaved,
    draftFailed: c.draftFailed,
    governanceLink: c.governanceLink,
  });
  const common = {
    communityId,
    targetId: "treasuryAdapter" as const,
    target: modules?.treasuryAdapter,
    accessManager: modules?.accessManager,
    abi: ADAPTER_ABI,
  };
  const capText = (e: PolicyEntryDto) => (Number(e.value) === 0 || !e.enabled ? t.limits.limitOff : `${Number((Number(e.value) / 100).toFixed(2))}%`);

  return (
    <div className="space-y-6">
      <p className="text-sm">{t.subtitle}</p>
      <TreasuryOverview communityId={communityId} />
      <TreasurySpendSection communityId={communityId} />

      <section className="space-y-3" aria-labelledby="treasury-policy">
        <h2 id="treasury-policy" className="text-base font-semibold">{t.policyTitle}</h2>
        {policy.isLoading ? <p>{t.loading}</p> : null}
        {policy.isError ? <p role="alert">{t.indexerUnavailable}</p> : null}
        {policy.data ? (
          <div className="grid gap-4 md:grid-cols-2">
            <PolicyList title={t.tokens} entries={policy.data.token} t={t} />
            <PolicyList title={t.destinations} entries={policy.data.destination} t={t} />
            <PolicyList title={t.adapters} entries={policy.data.vaultAdapter} t={t} />
            <PolicyList title={t.caps} entries={policy.data.capBps} fmt={capText} t={t} />
            <PolicyList title={t.calls} entries={policy.data.call} t={t} />
          </div>
        ) : null}
      </section>

      <details className="space-y-4">
        <summary className="cursor-pointer text-base font-semibold">{t.adminTitle}</summary>
        <div className="mt-4 space-y-6">
          <ModuleCallForm {...common} functionName="setTokenAllowed" labels={labelsFor(t.setTokenTitle)}
            fields={[{ name: "token", label: t.token, kind: "address" }, { name: "allowed", label: t.allowed, kind: "bool", defaultValue: "true" }]}
            buildArgs={(v) => [v.token, v.allowed]} summary={(v) => `${t.setTokenTitle}: ${String(v.token)} → ${String(v.allowed)}`} />
          <ModuleCallForm {...common} functionName="setDestinationAllowed" labels={labelsFor(t.setDestTitle)}
            fields={[{ name: "target", label: t.target, kind: "address" }, { name: "allowed", label: t.allowed, kind: "bool", defaultValue: "true" }]}
            buildArgs={(v) => [v.target, v.allowed]} summary={(v) => `${t.setDestTitle}: ${String(v.target)} → ${String(v.allowed)}`} />
          <ModuleCallForm {...common} functionName="setVaultAdapterAllowed" labels={labelsFor(t.setAdapterTitle)}
            fields={[{ name: "adapter", label: t.target, kind: "address" }, { name: "allowed", label: t.allowed, kind: "bool", defaultValue: "true" }]}
            buildArgs={(v) => [v.adapter, v.allowed]} summary={(v) => `${t.setAdapterTitle}: ${String(v.adapter)} → ${String(v.allowed)}`} />
          <ModuleCallForm {...common} functionName="setCapBps" labels={labelsFor(t.setCapTitle)}
            fields={[{ name: "token", label: t.token, kind: "address" }, { name: "cap", label: t.cap, kind: "text" }]}
            buildArgs={(v) => [v.token, parseCapBps(v.cap)]} summary={(v) => `${t.setCapTitle}: ${String(v.token)} = ${String(v.cap)}`} />
        </div>
      </details>

      <Link className="text-sm underline" href={`/communities/${communityId}/economy` as Route}>
        {t.back}
      </Link>
    </div>
  );
}
