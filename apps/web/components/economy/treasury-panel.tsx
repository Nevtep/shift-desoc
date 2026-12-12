"use client";

import { useState } from "react";
import type { Abi } from "viem";
import { useChainId, usePublicClient } from "wagmi";

import treasuryAdapterArtifact from "../../abis/TreasuryAdapter.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useTreasury } from "../../hooks/useTreasury";
import { decodeReason, formatCapBps, parseCapBps, type PolicyEntryDto } from "../../lib/economy/treasury";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { getTreasuryI18n } from "../../lib/i18n-economy-treasury";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";

const ADAPTER_ABI = treasuryAdapterArtifact.abi as Abi;

function PolicyList({ title, entries, fmt, t }: { title: string; entries: PolicyEntryDto[]; fmt?: (v: string) => string; t: ReturnType<typeof getTreasuryI18n> }) {
  return (
    <section className="card-tight text-sm">
      <h3 className="font-semibold">{title}</h3>
      {entries.length === 0 ? <p>{t.none}</p> : null}
      <ul>
        {entries.map((e) => (
          <li key={e.target}>
            {e.target} — {fmt ? fmt(e.value) : e.enabled ? t.enabled : t.disabled}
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
  const publicClient = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { data, isLoading, isError, refetch } = useTreasury(communityId);
  const [spend, setSpend] = useState({ token: "", to: "", amount: "" });
  const [result, setResult] = useState<string | null>(null);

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
    onSuccess: () => void refetch(),
  };

  async function validateSpend() {
    setResult(null);
    const address = modules?.treasuryAdapter as `0x${string}` | undefined;
    if (!address || !publicClient) return setResult(c.moduleMissing);
    const args = [spend.token, spend.to, BigInt(spend.amount || "0")] as const;
    try {
      const [ok, reason] = (await publicClient.readContract({ address, abi: ADAPTER_ABI, functionName: "validateSpend", args: [...args] })) as [boolean, string];
      if (!ok) return setResult(`${t.invalid} ${decodeReason(reason)}`);
      const [target, value, data] = (await publicClient.readContract({ address, abi: ADAPTER_ABI, functionName: "buildERC20TransferTx", args: [...args] })) as [string, bigint, string];
      setResult(`${t.valid} to=${target} value=${value} data=${data}`);
    } catch (error) {
      setResult(`${t.invalid} ${(error as { shortMessage?: string })?.shortMessage ?? String(error)}`);
    }
  }

  return (
    <div className="space-y-6">
      {isLoading ? <p>{c.loading}</p> : null}
      {isError ? <p role="alert">{c.indexerError}</p> : null}
      {data ? (
        <div className="grid gap-4 md:grid-cols-2">
          <PolicyList title={t.tokens} entries={data.policies.token} t={t} />
          <PolicyList title={t.destinations} entries={data.policies.destination} t={t} />
          <PolicyList title={t.adapters} entries={data.policies.vaultAdapter} t={t} />
          <PolicyList title={t.caps} entries={data.policies.capBps} fmt={formatCapBps} t={t} />
        </div>
      ) : null}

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

      <section className="card-tight space-y-2 text-sm" aria-label={t.previewTitle}>
        <h3 className="font-semibold">{t.previewTitle}</h3>
        <div className="grid gap-2 sm:grid-cols-3">
          <input className="rounded-md border px-2 py-1" placeholder={t.token} value={spend.token} onChange={(e) => setSpend((s) => ({ ...s, token: e.target.value }))} />
          <input className="rounded-md border px-2 py-1" placeholder={t.to} value={spend.to} onChange={(e) => setSpend((s) => ({ ...s, to: e.target.value }))} />
          <input className="rounded-md border px-2 py-1" placeholder={t.amount} value={spend.amount} onChange={(e) => setSpend((s) => ({ ...s, amount: e.target.value }))} />
        </div>
        <button type="button" className="btn-primary" onClick={() => void validateSpend()} disabled={!modules?.treasuryAdapter}>
          {t.validate}
        </button>
        {result ? <p data-testid="spend-result" className="break-all">{result}</p> : null}
      </section>

      {data && data.builds.length > 0 ? (
        <section className="card-tight text-sm">
          <h3 className="font-semibold">{t.builds}</h3>
          <ul>
            {data.builds.map((b) => (
              <li key={b.id}>
                {b.txKind} → {b.target} ({b.value})
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
