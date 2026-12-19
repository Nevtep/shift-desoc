"use client";

import type { Abi } from "viem";
import { useChainId } from "wagmi";

import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };
import storeCatalogArtifact from "../../abis/StoreCatalog.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useProjects } from "../../hooks/useProjects";
import { useMarketplaceCurrencies, useStoreOffers, useStoreOrders } from "../../hooks/useStore";
import { currencyState, isInvestmentCurrency, offerCurrencyOptions, offerProjectOptions } from "../../lib/commerce/currencies";
import { canCancelUndelivered, formatPrice, stockTypeName, ZERO_ROLE } from "../../lib/commerce/store";
import { getStoreI18n } from "../../lib/i18n-commerce-store";
import { DirectActionButton } from "../admin/direct-action-button";
import { ModuleCallForm } from "../admin/module-call-form";
import { ClaimsPanel } from "./claims-panel";
import { storeFormLabels } from "./store-form-labels";

const CATALOG_ABI = storeCatalogArtifact.abi as Abi;
const MARKET_ABI = marketplaceArtifact.abi as Abi;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const moment = (seconds: string | null) => (seconds === null ? "—" : new Date(Number(seconds) * 1000).toISOString().slice(0, 16).replace("T", " "));

/** Store manager: the catalog (offers, stock, open/close), accepted currencies, deliveries and the community side of claims. */
export function StoreAdminPanel({ communityId }: { communityId: number }) {
  const t = getStoreI18n();
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const offers = useStoreOffers(communityId);
  const orders = useStoreOrders(communityId);
  const currencies = useMarketplaceCurrencies(communityId);
  const projects = useProjects(communityId);
  const now = Math.floor(Date.now() / 1000);
  const overdue = orders.data?.overdue ?? [];
  const listedOrders = [...overdue, ...(orders.data?.orders ?? []).filter((o) => !overdue.some((x) => x.id === o.id))];
  const catalog = modules?.storeCatalog as string | undefined;
  const market = modules?.marketplace as string | undefined;
  const accessManager = modules?.accessManager as string | undefined;

  if (modules && !catalog) return <p>{t.notDeployed}</p>;

  const position = { name: "positionTokenId", label: t.positionTokenId, kind: "uint" as const };
  const catalogForm = { communityId, targetId: "storeCatalog" as const, target: catalog, accessManager, abi: CATALOG_ABI, onSuccess: () => void offers.refetch() };

  return (
    <div className="space-y-8" data-testid="store-admin">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t.catalog}</h2>
        <p className="text-sm">{t.housingOffer}</p>
        <ModuleCallForm
          {...catalogForm}
          functionName="createOffer" callerTokenField="positionTokenId"
          labels={storeFormLabels(t.createOffer)}
          fields={[
            { name: "stockType", label: t.stockType, kind: "number", defaultValue: "0" },
            { name: "provider", label: t.providerAddress, kind: "address", defaultValue: ZERO_ADDRESS },
            { name: "productId", label: t.productId, kind: "uint", defaultValue: "0" },
            { name: "basePrice", label: t.basePrice, kind: "uint" },
            { name: "stock", label: t.initialStock, kind: "uint", defaultValue: "0" },
            { name: "projectId", label: t.projectId, kind: "uint", defaultValue: "0", options: offerProjectOptions(projects.data?.projects ?? [], t.wholeCommunity) },
            { name: "currency", label: t.currency, kind: "address", defaultValue: ZERO_ADDRESS, help: t.currencyHelp, options: offerCurrencyOptions(currencies.data, t.investmentCurrency) },
            { name: "deliveryRole", label: t.deliveryRole, kind: "bytes32", defaultValue: ZERO_ROLE },
            { name: "metadataURI", label: t.metadataURI, kind: "text" },
            position,
          ]}
          buildArgs={(v) => [
            { stockType: v.stockType, provider: v.provider, productId: v.productId, basePrice: v.basePrice, stock: v.stock, projectId: v.projectId, currency: v.currency, deliveryRole: v.deliveryRole, metadataURI: String(v.metadataURI ?? "") },
            v.positionTokenId,
          ]}
          summary={(v) => `${t.createOffer}: ${stockTypeName(Number(v.stockType))}`}
        />
        <ModuleCallForm
          {...catalogForm}
          functionName="updateOffer" callerTokenField="positionTokenId"
          labels={storeFormLabels(t.updateOffer)}
          fields={[
            { name: "offerId", label: t.offerId, kind: "uint" },
            { name: "active", label: t.offerActive, kind: "bool", defaultValue: "true" },
            { name: "basePrice", label: t.newPrice, kind: "uint" },
            position,
          ]}
          buildArgs={(v) => [v.offerId, v.active, v.basePrice, v.positionTokenId]}
          summary={(v) => `${t.updateOffer}: #${String(v.offerId)}`}
        />
        <ModuleCallForm
          {...catalogForm}
          functionName="addStock" callerTokenField="positionTokenId"
          labels={storeFormLabels(t.addStock)}
          fields={[{ name: "offerId", label: t.offerId, kind: "uint" }, { name: "units", label: t.stockUnits, kind: "uint" }, position]}
          buildArgs={(v) => [v.offerId, v.units, v.positionTokenId]}
          summary={(v) => `${t.addStock}: #${String(v.offerId)} +${String(v.units)}`}
        />
        <ModuleCallForm
          {...catalogForm}
          functionName="removeStock" callerTokenField="positionTokenId"
          labels={storeFormLabels(t.removeStock)}
          fields={[{ name: "offerId", label: t.offerId, kind: "uint" }, { name: "units", label: t.stockUnits, kind: "uint" }, position]}
          buildArgs={(v) => [v.offerId, v.units, v.positionTokenId]}
          summary={(v) => `${t.removeStock}: #${String(v.offerId)} -${String(v.units)}`}
        />
        <ModuleCallForm
          {...catalogForm}
          functionName="setCommunityActive"
          labels={storeFormLabels(t.storeOpen)}
          fields={[{ name: "active", label: t.storeActive, kind: "bool", defaultValue: "true" }]}
          buildArgs={(v) => [v.active]}
          summary={(v) => `${t.storeOpen}: ${String(v.active)}`}
        />
        <ModuleCallForm {...catalogForm} functionName="pause" labels={storeFormLabels(t.pauseStore)} fields={[]} buildArgs={() => []} summary={() => t.pauseStore} />
        <ModuleCallForm {...catalogForm} functionName="unpause" labels={storeFormLabels(t.unpauseStore)} fields={[]} buildArgs={() => []} summary={() => t.unpauseStore} />
        <ul className="space-y-1 text-sm">
          {offers.data?.offers.map((o) => (
            <li key={o.id}>
              #{o.offerId} · {stockTypeName(o.stockType)} · {formatPrice(o.basePrice, null)} {isInvestmentCurrency(o.currency) ? t.investmentCurrency : o.currency} ·{" "}
              {o.projectId === "0" ? t.wholeCommunity : `${t.projectId} #${o.projectId}`} · {o.stock ?? "—"} · {o.active ? "active" : t.inactive}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3" aria-label={t.currencies}>
        <h2 className="text-lg font-semibold">{t.currencies}</h2>
        <p className="text-sm">{t.currenciesIntro}</p>
        <ul className="space-y-2 text-sm">
          {currencies.data?.investmentCurrency ? (
            <li className="break-all">
              {currencies.data.investmentCurrency} · {t.investmentCurrency}
            </li>
          ) : null}
          {(currencies.data?.currencies ?? []).map((c) => {
            const status = currencyState(c, now);
            return (
              <li key={c.id} className="space-y-1 break-all" data-testid={`currency-${c.currency}`}>
                <p>
                  {c.currency} · {t.currencyStates[status]}
                  {c.status === "pending" ? ` · ${t.objectionUntil} ${moment(c.objectionEndsAt)}` : ""}
                </p>
                {status === "ready" || status === "blocked" ? (
                  <DirectActionButton
                    communityId={communityId}
                    target={market}
                    abi={MARKET_ABI}
                    functionName="acceptCurrency"
                    args={[c.currency]}
                    label={status === "ready" ? t.acceptCurrency : t.closeRejectedCurrency}
                    onDone={() => void currencies.refetch()}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
        {market ? (
          <>
            <ModuleCallForm
              communityId={communityId}
              targetId="marketplace"
              target={market}
              accessManager={accessManager}
              abi={MARKET_ABI}
              functionName="proposeCurrency"
              labels={storeFormLabels(t.proposeCurrency)}
              fields={[{ name: "currency", label: t.currencyAddress, kind: "address" }]}
              buildArgs={(v) => [v.currency]}
              summary={(v) => `${t.proposeCurrency}: ${String(v.currency)}`}
              onSuccess={() => void currencies.refetch()}
            />
            <ModuleCallForm
              communityId={communityId}
              targetId="marketplace"
              target={market}
              accessManager={accessManager}
              abi={MARKET_ABI}
              functionName="removeCurrency"
              labels={storeFormLabels(t.removeCurrency)}
              fields={[{ name: "currency", label: t.currencyAddress, kind: "address" }]}
              buildArgs={(v) => [v.currency]}
              summary={(v) => `${t.removeCurrency}: ${String(v.currency)}`}
              onSuccess={() => void currencies.refetch()}
            />
          </>
        ) : null}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t.fulfillment}</h2>
        {market ? (
          <ModuleCallForm
            communityId={communityId}
            targetId="marketplace"
            target={market}
            accessManager={accessManager}
            abi={MARKET_ABI}
            functionName="markOrderDelivered" callerTokenField="positionTokenId"
            labels={storeFormLabels(t.markDelivered)}
            fields={[{ name: "orderId", label: t.orderId, kind: "uint" }, position]}
            buildArgs={(v) => [v.orderId, v.positionTokenId]}
            summary={(v) => `${t.markDelivered}: #${String(v.orderId)}`}
            onSuccess={() => void orders.refetch()}
          />
        ) : null}
        <ul className="space-y-1 text-sm">
          {listedOrders.map((o) => (
            <li key={o.id}>
              {t.order} #{o.orderId} · offer #{o.offerId} · {o.amount} · {t.orderStatus[o.status]}
              {market && canCancelUndelivered(o, now) ? (
                <DirectActionButton
                  communityId={communityId}
                  target={market}
                  abi={MARKET_ABI}
                  functionName="cancelUndeliveredOrder"
                  args={[BigInt(o.orderId)]}
                  label={t.refundUndelivered}
                  onDone={() => void orders.refetch()}
                />
              ) : null}
            </li>
          ))}
        </ul>
        <ClaimsPanel communityId={communityId} role="community" />
      </section>
    </div>
  );
}
