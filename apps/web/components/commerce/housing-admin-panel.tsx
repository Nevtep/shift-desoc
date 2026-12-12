"use client";

import { useState } from "react";
import type { Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";

import housingArtifact from "../../abis/HousingManager.json" assert { type: "json" };
import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useHousingData } from "../../hooks/useHousingData";
import { buildHousingOfferArgs, validateCancellationBps } from "../../lib/commerce/housing-admin";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { getHousingAdminI18n } from "../../lib/i18n-commerce-housing-admin";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";

const HOUSING_ABI = housingArtifact.abi as Abi;
const MARKET_ABI = marketplaceArtifact.abi as Abi;

export function HousingAdminPanel({ communityId }: { communityId: number }) {
  const t = getHousingAdminI18n();
  const c = getEconomyI18n().common;
  const chainId = useChainId();
  const { address } = useAccount();
  const client = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const housing = modules?.housingManager as `0x${string}` | undefined;
  const market = modules?.marketplace as `0x${string}` | undefined;
  const { data, refetch } = useHousingData(communityId);
  const [message, setMessage] = useState<string | null>(null);

  if (!housing) return <p>{t.notDeployed}</p>;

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

  async function publishOffer(unitId: string) {
    if (!client || !market || !housing) return;
    setMessage(null);
    try {
      const stable = (await client.readContract({ address: housing, abi: HOUSING_ABI, functionName: "stablecoin" } as never)) as `0x${string}`;
      await writeContractAsync({ address: market, abi: MARKET_ABI, functionName: "createOffer", args: [...buildHousingOfferArgs({ housing, unitId: BigInt(unitId), stablecoin: stable, metadataURI: "" })] as never });
      setMessage(t.submitted);
      void refetch();
    } catch {
      setMessage(t.failed);
    }
  }

  return (
    <div className="space-y-6" data-testid="housing-admin">
      {data ? (
        <section className="card-tight text-sm">
          <h2 className="text-lg font-semibold">{t.summary}</h2>
          <p>
            {t.units}: {data.summary.units} · {t.activeUnits}: {data.summary.activeUnits} · {t.totalStaked}: {data.summary.totalStaked}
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
          { name: "owner", label: t.unitOwner, kind: "address" },
          { name: "metadataURI", label: t.metadataURI, kind: "text" },
          { name: "basePrice", label: t.basePrice, kind: "uint" },
          { name: "capacity", label: t.capacity, kind: "uint" },
          { name: "cancellationBps", label: t.cancellationBps, kind: "uint", defaultValue: "0" },
        ]}
        buildArgs={(v) => {
          if (!validateCancellationBps(v.cancellationBps as bigint)) throw new Error("cancellation bps out of range");
          return [v.owner, v.metadataURI, v.basePrice, v.capacity, v.cancellationBps];
        }}
        summary={(v) => `${t.createUnit}: ${String(v.owner)}`}
        onSuccess={() => void refetch()}
      />

      <section className="space-y-2 text-sm">
        <h2 className="text-lg font-semibold">{t.units}</h2>
        {data && data.units.length === 0 ? <p>{t.noUnits}</p> : null}
        {data?.units.map((u) => (
          <article key={u.id} className="card-tight space-y-1" data-testid={`admin-unit-${u.unitId}`}>
            <p>
              #{u.unitId} · {u.owner} · {u.basePrice} · {u.active ? "active" : "paused"}
            </p>
            {address && u.owner === address.toLowerCase() && market ? (
              <>
                <p>{t.offerHint}</p>
                <button type="button" onClick={() => publishOffer(u.unitId)}>
                  {t.createOffer}
                </button>
              </>
            ) : null}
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
      {message ? <p role="status">{message}</p> : null}
    </div>
  );
}
