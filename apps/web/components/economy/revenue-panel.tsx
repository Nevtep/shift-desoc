"use client";

import { useState } from "react";
import type { Abi } from "viem";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import revenueRouterArtifact from "../../abis/RevenueRouter.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useRevenue } from "../../hooks/useRevenue";
import { CLAIMABLE_FUNCTION, REVENUE_KINDS, parseClaimKind, routeRevenueArgs } from "../../lib/economy/revenue";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { getRevenueI18n } from "../../lib/i18n-economy-revenue";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";
import { Input } from "../ui/input";
import { Select } from "../ui/select";
import { Button } from "../ui/button";

const ROUTER_ABI = revenueRouterArtifact.abi as Abi;

export function RevenuePanel({ communityId }: { communityId: number }) {
  const base_t = getEconomyI18n();
  const t = { common: base_t.common, revenue: getRevenueI18n() };
  const chainId = useChainId();
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { data, isLoading, isError, refetch } = useRevenue(communityId);
  const [preview, setPreview] = useState({ kind: "investment", tokenId: "", token: "" });
  const [claimable, setClaimable] = useState<string | null>(null);

  const base = {
    authorityVerified: t.common.authorityVerified,
    authorityGovernance: t.common.authorityGovernance,
    authorityChecking: t.common.authorityChecking,
    walletDisconnected: t.common.walletDisconnected,
    moduleMissing: t.common.moduleMissing,
    success: t.common.success,
    draftSaved: t.common.draftSaved,
    draftFailed: t.common.draftFailed,
    governanceLink: t.common.governanceLink,
    submitDirect: t.revenue.submit,
    submitGovernance: t.revenue.submitGov,
  };
  const labelsFor = (title: string): ModuleCallFormLabels => ({ ...base, title });
  const common = {
    communityId,
    targetId: "revenueRouter" as const,
    target: modules?.revenueRouter,
    accessManager: modules?.accessManager,
    abi: ROUTER_ABI,
    onSuccess: () => void refetch(),
  };

  async function checkClaimable() {
    setClaimable(null);
    try {
      const kind = parseClaimKind(preview.kind);
      const value = await publicClient?.readContract({
        address: modules!.revenueRouter as `0x${string}`,
        abi: ROUTER_ABI,
        functionName: CLAIMABLE_FUNCTION[kind],
        args: [BigInt(preview.tokenId), preview.token as `0x${string}`],
      });
      setClaimable(String(value));
    } catch (error) {
      setClaimable(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <div className="space-y-6">
      {isLoading ? <p>{t.common.loading}</p> : null}
      {isError ? <p role="alert">{t.common.indexerError}</p> : null}
      {data ? (
        <>
          <section className="card-tight space-y-1 text-sm">
            <p>
              <strong>{t.revenue.treasury}:</strong> {data.treasury ?? t.revenue.notSet}
            </p>
            <h3 className="font-semibold">{t.revenue.tokens}</h3>
            {data.tokens.length === 0 ? <p>{t.common.empty}</p> : null}
            <ul>
              {data.tokens.map((tok) => (
                <li key={tok.token}>
                  {tok.token} — {tok.supported ? t.revenue.supported : t.revenue.unsupported}
                </li>
              ))}
            </ul>
          </section>
          <section className="card-tight overflow-x-auto">
            <h3 className="font-semibold">{t.revenue.totals}</h3>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left">
                  <th>{t.revenue.colToken}</th>
                  {REVENUE_KINDS.map((kind) => (
                    <th key={kind}>{t.revenue.kinds[kind]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Object.entries(data.totals).map(([token, v]) => (
                  <tr key={token} data-testid={`revenue-total-${token}`}>
                    <td>{token}</td>
                    {REVENUE_KINDS.map((kind) => (
                      <td key={kind}>{v[kind]}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className="card-tight text-sm">
            <h3 className="font-semibold">{t.revenue.events}</h3>
            <ul>
              {data.events.map((e) => (
                <li key={e.id}>
                  {t.revenue.kinds[e.kind] ?? e.kind}
                  {e.kind === "project" && e.extra ? ` #${e.extra}` : ""} · {e.token.slice(0, 10)}… · {e.amount}
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}

      <ModuleCallForm
        {...common}
        functionName="setSupportedToken"
        labels={labelsFor(t.revenue.setTokenTitle)}
        fields={[
          { name: "token", label: t.revenue.token, kind: "address" },
          { name: "supported", label: t.revenue.supportedField, kind: "bool", defaultValue: "true" },
        ]}
        buildArgs={(v) => [v.token, v.supported]}
        summary={(v) => `${t.revenue.setTokenTitle}: ${String(v.token)} → ${String(v.supported)}`}
      />
      <ModuleCallForm
        {...common}
        functionName="setCommunityTreasury"
        labels={labelsFor(t.revenue.setTreasuryTitle)}
        fields={[{ name: "treasury", label: t.revenue.treasuryField, kind: "address" }]}
        buildArgs={(v) => [v.treasury]}
        summary={(v) => `${t.revenue.setTreasuryTitle}: ${String(v.treasury)}`}
      />
      <ModuleCallForm
        {...common}
        functionName="routeRevenue"
        labels={labelsFor(t.revenue.routeTitle)}
        fields={[
          { name: "token", label: t.revenue.token, kind: "address" },
          { name: "amount", label: t.revenue.amount, kind: "uint", help: t.revenue.routeHelp },
          { name: "projectId", label: t.revenue.projectId, kind: "uint", defaultValue: "0" },
        ]}
        buildArgs={(v) => routeRevenueArgs({ token: v.token, amount: v.amount, projectId: v.projectId })}
        summary={(v) => `${t.revenue.routeTitle}: ${String(v.amount)} ${String(v.token)}`}
      />

      <section className="card-tight space-y-2 text-sm" aria-label={t.revenue.claimTitle}>
        <h3 className="font-semibold">{t.revenue.claimTitle}</h3>
        <div className="grid gap-2 sm:grid-cols-3">
          <Select className="rounded-md border px-2 py-1" value={preview.kind} onChange={(e) => setPreview((p) => ({ ...p, kind: e.target.value }))}>
            <option value="investment">{t.revenue.kindInvestment}</option>
            <option value="position">{t.revenue.kindPosition}</option>
          </Select>
          <Input className="rounded-md border px-2 py-1" placeholder={t.revenue.tokenId} value={preview.tokenId} onChange={(e) => setPreview((p) => ({ ...p, tokenId: e.target.value }))} />
          <Input className="rounded-md border px-2 py-1" placeholder={t.revenue.token} value={preview.token} onChange={(e) => setPreview((p) => ({ ...p, token: e.target.value }))} />
        </div>
        <Button type="button" onClick={() => void checkClaimable()} disabled={!modules?.revenueRouter}>
          {t.revenue.check}
        </Button>
        {claimable !== null ? <p data-testid="claimable">{t.revenue.claimable}: {claimable}</p> : null}
      </section>
      <ModuleCallForm
        {...common}
        unrestricted
        functionName="claimInvestment"
        labels={labelsFor(`${t.revenue.claimTitle} · ${t.revenue.kindInvestment}`)}
        fields={[
          { name: "tokenId", label: t.revenue.tokenId, kind: "uint" },
          { name: "token", label: t.revenue.token, kind: "address" },
          { name: "to", label: t.revenue.to, kind: "address", defaultValue: address ?? "" },
        ]}
        buildArgs={(v) => [v.tokenId, v.token, v.to]}
        summary={() => t.revenue.claimTitle}
      />
      <ModuleCallForm
        {...common}
        unrestricted
        functionName="claimPosition"
        labels={labelsFor(`${t.revenue.claimTitle} · ${t.revenue.kindPosition}`)}
        fields={[
          { name: "tokenId", label: t.revenue.tokenId, kind: "uint" },
          { name: "token", label: t.revenue.token, kind: "address" },
          { name: "to", label: t.revenue.to, kind: "address", defaultValue: address ?? "" },
        ]}
        buildArgs={(v) => [v.tokenId, v.token, v.to]}
        summary={() => t.revenue.claimTitle}
      />
    </div>
  );
}
