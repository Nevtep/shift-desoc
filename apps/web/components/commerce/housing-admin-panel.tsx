"use client";

import type { Abi } from "viem";
import { useAccount, useChainId } from "wagmi";

import housingArtifact from "../../abis/HousingManager.json" assert { type: "json" };
import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useHousingData } from "../../hooks/useHousingData";
import { buildHousingOfferArgs, validateCancellationBps } from "../../lib/commerce/housing-admin";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { getHousingAdminI18n } from "../../lib/i18n-commerce-housing-admin";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";
import { moduleReadFallback } from "../ui/module-read-notice";

const HOUSING_ABI = housingArtifact.abi as Abi;
const MARKET_ABI = marketplaceArtifact.abi as Abi;

export function HousingAdminPanel({ communityId }: { communityId: number }) {
  const t = getHousingAdminI18n();
  const c = getEconomyI18n().common;
  const chainId = useChainId();
  const { address } = useAccount();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesRead;
  const housing = modules?.housingManager as `0x${string}` | undefined;
  const market = modules?.marketplace as `0x${string}` | undefined;
  const { data, refetch } = useHousingData(communityId);

  const fallback = moduleReadFallback(modulesRead, housing, <p>{t.notDeployed}</p>);
  if (fallback || !housing) return <>{fallback}</>;

  const labels: ModuleCallFormLabels = {
    title: t.createUnit,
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
  };

  return (
    <div className="space-y-6" data-testid="housing-admin">
      {data ? (
        <section className="card-tight text-sm">
          <h2 className="text-lg font-semibold">{t.summary}</h2>
          <p>
            {t.units}: {data.summary.units} · {t.activeUnits}: {data.summary.activeUnits}
          </p>
        </section>
      ) : null}

      <ModuleCallForm
        communityId={communityId}
        targetId="housingManager"
        target={housing}
        accessManager={modules?.accessManager}
        abi={HOUSING_ABI}
        functionName="createUnit"
        labels={labels}
        fields={[
          { name: "metadataURI", label: t.metadataURI, kind: "text" },
          { name: "basePrice", label: t.basePrice, kind: "uint" },
          { name: "capacity", label: t.capacity, kind: "uint" },
          { name: "cancellationBps", label: t.cancellationBps, kind: "uint", defaultValue: "0" },
        ]}
        buildArgs={(v) => {
          if (!validateCancellationBps(v.cancellationBps as bigint)) throw new Error("cancellation bps out of range");
          return [v.metadataURI, v.basePrice, v.capacity, v.cancellationBps];
        }}
        summary={(v) => `${t.createUnit}: ${String(v.metadataURI)}`}
        onSuccess={() => void refetch()}
      />

      <ModuleCallForm
        communityId={communityId}
        targetId="housingManager"
        target={housing}
        accessManager={modules?.accessManager}
        abi={HOUSING_ABI}
        functionName="updateUnit"
        labels={{ ...labels, title: t.updateUnit }}
        fields={[
          { name: "unitId", label: t.unitId, kind: "uint" },
          { name: "active", label: t.unitActive, kind: "bool", defaultValue: "true" },
          { name: "basePrice", label: t.unitNewPrice, kind: "uint", defaultValue: "0" },
        ]}
        buildArgs={(v) => [v.unitId, v.active, v.basePrice]}
        summary={(v) => `${t.updateUnit}: #${String(v.unitId)}`}
        onSuccess={() => void refetch()}
      />

      {market ? (
        <>
          <p className="text-sm">{t.offerHint}</p>
          <ModuleCallForm
            communityId={communityId}
            targetId="marketplace"
            target={market}
            accessManager={modules?.accessManager}
            abi={MARKET_ABI}
            functionName="createOffer"
            labels={{ ...labels, title: t.createOffer }}
            fields={[
              { name: "unitId", label: t.unitId, kind: "uint" },
              { name: "operator", label: t.operator, kind: "address", defaultValue: address ?? "", help: t.wired },
              { name: "metadataURI", label: t.metadataURI, kind: "text" },
            ]}
            buildArgs={(v) => [...buildHousingOfferArgs({ housing, unitId: v.unitId as bigint, operator: v.operator as `0x${string}`, metadataURI: String(v.metadataURI ?? "") })]}
            summary={(v) => `${t.createOffer}: #${String(v.unitId)}`}
          />
        </>
      ) : null}

      <section className="space-y-2 text-sm">
        <h2 className="text-lg font-semibold">{t.units}</h2>
        {data && data.units.length === 0 ? <p>{t.noUnits}</p> : null}
        {data?.units.map((u) => (
          <article key={u.id} className="card-tight space-y-1" data-testid={`admin-unit-${u.unitId}`}>
            <p>
              #{u.unitId} · {u.owner} · {u.basePrice} · {u.active ? "active" : "paused"}
            </p>
          </article>
        ))}
      </section>

      <section className="space-y-2 text-sm">
        <h2 className="text-lg font-semibold">{t.reservations}</h2>
        {data && data.reservations.length === 0 ? <p>{t.noReservations}</p> : null}
        <ul>
          {data?.reservations.map((r) => (
            <li key={r.id}>
              #{r.reservationId} · unit {r.unitId} · {r.status} · {r.guest}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
