"use client";

import { useMemo, useState } from "react";
import type { Abi } from "viem";
import { useAccount, useChainId, useReadContract } from "wagmi";

import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };
import commerceDisputesArtifact from "../../abis/CommerceDisputes.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { usePurchase } from "../../hooks/usePurchase";
import { useStoreOffers, useStoreOrders } from "../../hooks/useStore";
import { canCancelUndelivered, canOpenClaim, describeStock, formatPrice, isPurchasable, type StoreOfferDto, type StoreOrderDto } from "../../lib/commerce/store";
import { dateToUnix, encodeHousingParams } from "../../lib/commerce/purchase";
import { getStoreI18n } from "../../lib/i18n-commerce-store";
import { ModuleCallForm } from "../admin/module-call-form";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { storeFormLabels } from "./store-form-labels";

const MARKET_ABI = marketplaceArtifact.abi as Abi;
const DISPUTES_ABI = commerceDisputesArtifact.abi as Abi;
const PROVIDER_STOCK = 2;
const NO_ADDRESS = /^0x0{40}$/;

type Appeals = "unknown" | "none" | "available";

/** Claims need an arbitrator: without one `claimOrder` reverts `NoArbitrator`. Unknown until the read answers. */
function useAppeals(disputes: string | undefined): Appeals {
  // A community can run the store without the disputes module: nobody can claim there.
  const missing = disputes !== undefined && NO_ADDRESS.test(disputes);
  const { data } = useReadContract({
    address: disputes as `0x${string}` | undefined,
    abi: DISPUTES_ABI,
    functionName: "arbitrator",
    // Governance can change the arbitrator while the page stays open.
    query: { enabled: Boolean(disputes) && !missing, refetchInterval: 15_000 },
  });
  if (missing) return "none";
  if (typeof data !== "string") return "unknown";
  return NO_ADDRESS.test(data) ? "none" : "available";
}

function statusText(t: ReturnType<typeof getStoreI18n>, status: ReturnType<typeof usePurchase>["status"]): string | null {
  if (status.kind === "idle") return null;
  if (status.kind === "error") return t.status[status.reason];
  return t.status[status.kind];
}

function blockedText(t: ReturnType<typeof getStoreI18n>, blocked: ReturnType<typeof usePurchase>["plan"]["blocked"]): string | null {
  switch (blocked) {
    case "noWallet":
      return t.blockedNoWallet;
    case "noPrice":
      return t.blockedNoPrice;
    case "insufficientBalance":
      return t.blockedInsufficient;
    case "storePaused":
      return t.blockedPaused;
    case "communityInactive":
      return t.blockedCommunityInactive;
    case "offerInactive":
      return t.blockedOfferInactive;
    default:
      return null;
  }
}

function OfferCard({ communityId, offer, appeals }: { communityId: number; offer: StoreOfferDto; appeals: Appeals }) {
  const t = getStoreI18n();
  const isProvider = offer.stockType === PROVIDER_STOCK;
  const [checkIn, setCheckIn] = useState("");
  const [checkOut, setCheckOut] = useState("");
  const params = useMemo<`0x${string}` | null>(() => {
    if (!isProvider) return "0x";
    const a = dateToUnix(checkIn);
    const b = dateToUnix(checkOut);
    if (a === null || b === null) return null;
    try {
      return encodeHousingParams(a, b);
    } catch {
      return null;
    }
  }, [isProvider, checkIn, checkOut]);
  const purchase = usePurchase({ communityId, offerId: offer.offerId, provider: isProvider ? offer.provider : null, productId: isProvider ? offer.productId : null, params: params ?? "0x" });
  const stock = describeStock(offer);
  const message = statusText(t, purchase.status);
  const blocked = blockedText(t, purchase.plan.blocked);
  const busy = ["simulating", "awaiting_signature", "confirming"].includes(purchase.status.kind);

  return (
    <article className="card-tight space-y-2 text-sm" data-testid={`offer-${offer.offerId}`}>
      <p className="font-semibold">
        #{offer.offerId} · {t.price}: {formatPrice(purchase.price ?? offer.basePrice, purchase.decimals)} {purchase.symbol}
      </p>
      <p>
        {t.stock}: {stock.kind === "counted" ? `${stock.units ?? 0} ${t.units}` : stock.kind === "unlimited" ? t.unlimited : t.provider}
        {offer.active ? "" : ` · ${t.inactive}`}
      </p>
      {isProvider ? (
        <div className="flex flex-wrap gap-3">
          <label className="space-y-1">
            <span>{t.checkIn}</span>
            <Input type="date" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} />
          </label>
          <label className="space-y-1">
            <span>{t.checkOut}</span>
            <Input type="date" value={checkOut} onChange={(e) => setCheckOut(e.target.value)} />
          </label>
        </div>
      ) : null}
      {isProvider && params === null ? <p>{t.datesInvalid}</p> : null}
      {appeals === "none" ? <p>{t.noAppeals}</p> : null}
      {appeals === "unknown" ? <p>{t.appealsUnknown}</p> : null}
      {blocked ? <p>{blocked}</p> : null}
      {purchase.plan.needsApproval && !purchase.plan.blocked ? <p>{t.approveHint}</p> : null}
      <div className="flex gap-2">
        {purchase.plan.needsApproval ? (
          <Button onClick={() => void purchase.approve()} busy={busy} disabled={Boolean(purchase.plan.blocked) || appeals === "unknown" || !isPurchasable(offer)}>
            {t.approve}
          </Button>
        ) : null}
        <Button onClick={() => void purchase.buy()} busy={busy} disabled={Boolean(purchase.plan.blocked) || appeals === "unknown" || purchase.plan.needsApproval || params === null || !isPurchasable(offer)}>
          {t.buy}
        </Button>
      </div>
      {message ? <p role="status">{message}</p> : null}
    </article>
  );
}

function OrderRow({ communityId, order, market, disputes, appeals, accessManager, onDone }: { communityId: number; order: StoreOrderDto; market: string; disputes?: string; appeals: Appeals; accessManager?: string; onDone: () => void }) {
  const t = getStoreI18n();
  const now = Math.floor(Date.now() / 1000);
  return (
    <article className="card-tight space-y-2 text-sm" data-testid={`order-${order.orderId}`}>
      <p>
        {t.order} #{order.orderId} · offer #{order.offerId} · {order.amount} · {t.orderStatus[order.status]}
      </p>
      {order.status === "escrowed" && order.deliverBy && BigInt(order.deliverBy) > 0n ? (
        <p>
          {t.deliverBy}: {new Date(Number(order.deliverBy) * 1000).toLocaleString()}
        </p>
      ) : null}
      {canCancelUndelivered(order, now) ? (
        <ModuleCallForm
          communityId={communityId}
          targetId="marketplace"
          target={market}
          accessManager={accessManager}
          abi={MARKET_ABI}
          functionName="cancelUndeliveredOrder"
          unrestricted
          labels={storeFormLabels(t.cancelUndelivered)}
          fields={[]}
          buildArgs={() => [BigInt(order.orderId)]}
          summary={() => `${t.cancelUndelivered}: #${order.orderId}`}
          onSuccess={onDone}
        />
      ) : null}
      {order.status === "fulfilled" ? (
        <ModuleCallForm
          communityId={communityId}
          targetId="marketplace"
          target={market}
          accessManager={accessManager}
          abi={MARKET_ABI}
          functionName="settleOrder"
          unrestricted
          labels={storeFormLabels(t.settle)}
          fields={[]}
          buildArgs={() => [BigInt(order.orderId)]}
          summary={() => `${t.settle}: #${order.orderId}`}
          onSuccess={onDone}
        />
      ) : null}
      {canOpenClaim(order) && disputes && appeals === "available" ? (
        <ModuleCallForm
          communityId={communityId}
          targetId="commerceDisputes"
          target={disputes}
          accessManager={accessManager}
          abi={DISPUTES_ABI}
          functionName="claimOrder"
          unrestricted
          labels={storeFormLabels(t.claim)}
          fields={[
            { name: "amount", label: t.claimAmount, kind: "uint", defaultValue: order.amount },
            { name: "evidenceURI", label: t.claimEvidence, kind: "text" },
          ]}
          buildArgs={(v) => [BigInt(order.orderId), v.amount, String(v.evidenceURI ?? "")]}
          summary={() => `${t.claim}: #${order.orderId}`}
          onSuccess={onDone}
        />
      ) : null}
    </article>
  );
}

export function StorePanel({ communityId }: { communityId: number }) {
  const t = getStoreI18n();
  const chainId = useChainId();
  const { address } = useAccount();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const offers = useStoreOffers(communityId);
  const orders = useStoreOrders(communityId, address);
  const appeals = useAppeals(modules?.commerceDisputes as string | undefined);

  if (modules && !modules.storeCatalog) return <p>{t.notDeployed}</p>;

  return (
    <div className="space-y-6" data-testid="store-panel">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t.offers}</h2>
        {offers.isLoading ? <p>{t.loading}</p> : null}
        {offers.isError ? <p>{t.indexerError}</p> : null}
        {offers.data && offers.data.offers.length === 0 ? <p>{t.noOffers}</p> : null}
        <div className="grid gap-3 md:grid-cols-2">
          {offers.data?.offers.map((offer) => (
            <OfferCard key={offer.id} communityId={communityId} offer={offer} appeals={appeals} />
          ))}
        </div>
      </section>

      {address ? (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">{t.myOrders}</h2>
          {orders.data && orders.data.orders.length === 0 ? <p>{t.noOrders}</p> : null}
          {modules?.marketplace
            ? orders.data?.orders.map((order) => (
                <OrderRow
                  key={order.id}
                  communityId={communityId}
                  order={order}
                  market={modules.marketplace as string}
                  disputes={modules.commerceDisputes as string | undefined}
                  appeals={appeals}
                  accessManager={modules.accessManager as string | undefined}
                  onDone={() => void orders.refetch()}
                />
              ))
            : null}
        </section>
      ) : null}
    </div>
  );
}
