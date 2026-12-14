"use client";

import type { Abi } from "viem";
import { useAccount } from "wagmi";

import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };
import type { CommunityModules } from "../../hooks/useCommunityModules";
import { useCommunityTokenOnchain } from "../../hooks/useCommunityTokenData";
import { useMarketplaceOffers } from "../../hooks/useMarketplaceData";
import { buildCreateOfferArgs, buildOfferUpdateArgs, buildRefundPolicyArgs, parseOfferForm } from "../../lib/commerce/marketplace-admin";
import { parseTokenAmount } from "../../lib/economy/token-member";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { getMarketplaceAdminI18n } from "../../lib/i18n-commerce-marketplace-admin";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";

const ABI = marketplaceArtifact.abi as Abi;

/**
 * Offers are created and managed by governance or the admin (SHI-288/SHI-319 S1): `createOffer`/`updateOffer`
 * are restricted, and the only payment token is the community token, so there is no stablecoin input. Both
 * forms run on `useWriteSurface` through `ModuleCallForm` (direct, proposal draft, or disabled with a reason).
 */
export function OffersAdmin({ communityId, modules }: { communityId: number; modules: CommunityModules | null | undefined }) {
  const t = getMarketplaceAdminI18n();
  const c = getEconomyI18n().common;
  const { address } = useAccount();
  const { state } = useCommunityTokenOnchain(modules?.communityToken);
  const { offers, refetch } = useMarketplaceOffers(communityId);
  const decimals = state?.decimals ?? null;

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
    target: modules?.marketplace,
    accessManager: modules?.accessManager,
    abi: ABI,
    onSuccess: () => void refetch(),
  };

  return (
    <section className="space-y-4" data-testid="offers-admin">
      <h2 className="text-lg font-semibold">{t.offersTitle}</h2>
      <p className="text-sm">{t.paymentNote}</p>

      {decimals === null ? (
        <p role="alert" className="text-sm">
          {t.decimalsUnavailable}
        </p>
      ) : (
        <ModuleCallForm
          {...common}
          functionName="createOffer"
          labels={labelsFor(t.createOffer)}
          fields={[
            { name: "price", label: t.offerPrice, kind: "text", placeholder: "10.50" },
            { name: "operator", label: t.offerOperator, kind: "text", defaultValue: address ?? "" },
            { name: "metadataURI", label: t.offerMetadata, kind: "text" },
            { name: "cohortTag", label: t.offerCohortTag, kind: "text", defaultValue: "0" },
          ]}
          buildArgs={(v) => {
            const parsed = parseOfferForm({ price: String(v.price ?? ""), operator: String(v.operator ?? ""), metadataURI: String(v.metadataURI ?? ""), cohortTag: String(v.cohortTag ?? "") }, decimals);
            if (!parsed.ok) throw new Error(parsed.reason === "price" ? t.invalidPrice : parsed.reason === "cohortTag" ? t.invalidCohortTag : t.invalidOperator);
            return [...buildCreateOfferArgs(parsed.value)];
          }}
          summary={(v) => `${t.createOffer}: ${String(v.price)}`}
        />
      )}

      <ModuleCallForm
        {...common}
        functionName="updateOffer"
        labels={labelsFor(t.updateOffer)}
        fields={[
          { name: "offerId", label: t.offerId, kind: "uint" },
          { name: "active", label: t.offerActive, kind: "bool", defaultValue: "true" },
          { name: "price", label: t.offerNewPrice, kind: "text", defaultValue: "0" },
        ]}
        buildArgs={(v) => {
          const raw = String(v.price ?? "0").trim();
          const price = raw === "0" || raw === "" ? 0n : decimals === null ? null : parseTokenAmount(raw, decimals);
          if (price === null) throw new Error(t.invalidPrice);
          return [...buildOfferUpdateArgs({ offerId: v.offerId as bigint, active: Boolean(v.active), basePrice: price })];
        }}
        summary={(v) => `${t.updateOffer}: #${String(v.offerId)} → ${String(v.active)}`}
      />

      <ModuleCallForm
        {...common}
        functionName="setRefundPolicy"
        labels={labelsFor(t.setRefundPolicy)}
        fields={[
          { name: "offerId", label: t.offerId, kind: "uint" },
          { name: "refundBps", label: t.refundBps, kind: "uint", defaultValue: "0" },
          { name: "feePayer", label: t.feePayer, kind: "uint", defaultValue: "0" },
          { name: "buyerFeeShareBps", label: t.buyerFeeShareBps, kind: "uint", defaultValue: "0" },
        ]}
        buildArgs={(v) => {
          const r = buildRefundPolicyArgs({ offerId: v.offerId as bigint, refundBps: v.refundBps as bigint, feePayer: v.feePayer as bigint, buyerFeeShareBps: v.buyerFeeShareBps as bigint });
          if (!r.ok) throw new Error(t.invalidRefundPolicy);
          return [...r.args];
        }}
        summary={(v) => `${t.setRefundPolicy}: #${String(v.offerId)} → ${String(v.refundBps)} bps`}
      />

      {offers.length === 0 ? <p className="text-sm">{t.noOffers}</p> : null}
      <ul className="text-sm">
        {offers.map((o) => (
          <li key={o.id} data-testid={`admin-offer-${o.offerId}`}>
            #{o.offerId} · {o.seller} · {o.active ? "" : t.inactiveOffer}
          </li>
        ))}
      </ul>
    </section>
  );
}
