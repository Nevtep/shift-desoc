"use client";

import { useEffect, useState } from "react";
import type { Abi } from "viem";
import { useChainId, usePublicClient } from "wagmi";

import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useMarketplaceOrders } from "../../hooks/useMarketplaceData";
import { marketplaceReadiness, type MarketplaceConfig } from "../../lib/commerce/marketplace-admin";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { getMarketplaceAdminI18n } from "../../lib/i18n-commerce-marketplace-admin";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";
import { OffersAdmin } from "./offers-admin";

const ABI = marketplaceArtifact.abi as Abi;

export function MarketplaceAdminPanel({ communityId }: { communityId: number }) {
  const t = getMarketplaceAdminI18n();
  const c = getEconomyI18n().common;
  const chainId = useChainId();
  const client = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const market = modules?.marketplace as `0x${string}` | undefined;
  const { data: orders } = useMarketplaceOrders(communityId);
  const [config, setConfig] = useState<MarketplaceConfig | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!market || !client) return;
    let cancelled = false;
    const read = (functionName: string) => client.readContract({ address: market, abi: ABI, functionName } as never);
    Promise.all([read("communityActive"), read("communityTokens"), read("revenueRouter"), read("commerceDisputes")])
      .then(([active, communityToken, revenueRouter, commerceDisputes]) => {
        if (!cancelled) setConfig({ active: Boolean(active), communityToken: String(communityToken), revenueRouter: String(revenueRouter), commerceDisputes: String(commerceDisputes) });
      })
      .catch(() => !cancelled && setConfig(null));
    return () => {
      cancelled = true;
    };
  }, [market, client, tick]);

  if (!market) return <p>{t.notDeployed}</p>;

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
    targetId: "marketplace" as const,
    target: market,
    accessManager: modules?.accessManager,
    abi: ABI,
    onSuccess: () => setTick((n) => n + 1),
  };
  const missing = config ? marketplaceReadiness(config) : [];
  const show = (v: string | undefined) => (v && !/^0x0+$/.test(v) ? v : t.notSet);

  return (
    <div className="space-y-6" data-testid="marketplace-admin">
      <section className="card-tight space-y-1 text-sm">
        <h2 className="text-lg font-semibold">{t.config}</h2>
        {config ? (
          <>
            <p>
              {t.active}: {config.active ? t.yes : t.no}
            </p>
            <p>
              {t.communityToken}: {show(config.communityToken)}
            </p>
            <p>
              {t.revenueRouter}: {show(config.revenueRouter)}
            </p>
            <p>
              {t.commerceDisputes}: {show(config.commerceDisputes)}
            </p>
            <p data-testid="marketplace-readiness">{missing.length === 0 ? t.ready : `${t.missing}: ${missing.map((m) => t[m]).join(", ")}`}</p>
          </>
        ) : null}
      </section>

      <OffersAdmin communityId={communityId} modules={modules} />

      <ModuleCallForm {...common} functionName="setCommunityActive" labels={labelsFor(t.setActive)} fields={[{ name: "active", label: t.activeFlag, kind: "bool" }]} buildArgs={(v) => [v.active]} summary={(v) => `${t.setActive}: ${String(v.active)}`} />
      <ModuleCallForm {...common} functionName="setCommunityToken" labels={labelsFor(t.setToken)} fields={[{ name: "token", label: t.address, kind: "address" }]} buildArgs={(v) => [v.token]} summary={(v) => `${t.setToken}: ${String(v.token)}`} />
      <ModuleCallForm {...common} functionName="setRevenueRouter" labels={labelsFor(t.setRouter)} fields={[{ name: "router", label: t.address, kind: "address" }]} buildArgs={(v) => [v.router]} summary={(v) => `${t.setRouter}: ${String(v.router)}`} />
      <ModuleCallForm {...common} functionName="setCommerceDisputes" labels={labelsFor(t.setDisputes)} fields={[{ name: "disputes", label: t.address, kind: "address" }]} buildArgs={(v) => [v.disputes]} summary={(v) => `${t.setDisputes}: ${String(v.disputes)}`} />

      <section className="card-tight space-y-2 text-sm">
        <h2 className="text-lg font-semibold">{t.allOrders}</h2>
        {orders ? (
          <p>
            {t.openEscrow}: {orders.summary.openEscrow} · {t.settled}: {orders.summary.settledVolume} · {t.refunded}: {orders.summary.refundedVolume} · {t.cancelledRefund}: {orders.summary.cancelledRefundVolume} · {t.cancelledSeller}: {orders.summary.cancelledSellerVolume}
          </p>
        ) : null}
        {orders && orders.orders.length === 0 ? <p>{t.noOrders}</p> : null}
        <ul>
          {orders?.orders.map((o) => (
            <li key={o.id}>
              #{o.orderId} · offer {o.offerId} · {o.status} · {o.amount}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
