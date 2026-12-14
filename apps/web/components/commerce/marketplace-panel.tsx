"use client";

import { useCallback, useEffect, useState } from "react";
import { erc20Abi, formatUnits, zeroAddress, type Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";

import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useMarketplaceOffers, useMarketplaceOrders } from "../../hooks/useMarketplaceData";
import { disputeDeadline, orderActions, paymentOptions, type OfferDto, type OrderAction, type OrderDto, type PricedOffer } from "../../lib/commerce/marketplace";
import { getMarketplaceI18n } from "../../lib/i18n-commerce-marketplace";

const ABI = marketplaceArtifact.abi as Abi;

type OnchainOffer = PricedOffer & { active: boolean };

export function MarketplacePanel({ communityId }: { communityId: number }) {
  const t = getMarketplaceI18n();
  const chainId = useChainId();
  const { address } = useAccount();
  const client = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const market = modules?.marketplace as `0x${string}` | undefined;
  const communityToken = (modules?.communityToken ?? zeroAddress) as string;
  const { offers, refetch: refetchOffers } = useMarketplaceOffers(communityId);
  const { data: ordersData, refetch: refetchOrders } = useMarketplaceOrders(communityId, address);
  const [details, setDetails] = useState<Record<string, OnchainOffer>>({});
  const [flags, setFlags] = useState<Record<string, { canOpenDispute: boolean; canSettle: boolean }>>({});
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [messageIsError, setMessageIsError] = useState(false);
  const [form, setForm] = useState({ basePrice: "", pricingCurrency: "", acceptToken: true, acceptStable: false, discountBps: "0", stablecoin: "", metadataURI: "" });

  useEffect(() => {
    if (!market || !client) return;
    let cancelled = false;
    (async () => {
      const next: Record<string, OnchainOffer> = {};
      for (const o of offers.slice(0, 30)) {
        const r = (await client.readContract({ address: market, abi: ABI, functionName: "getOffer", args: [BigInt(o.offerId)] } as never)) as Record<string, unknown>;
        next[o.offerId] = {
          acceptCommunityToken: Boolean(r.acceptCommunityToken),
          acceptStablecoin: Boolean(r.acceptStablecoin),
          communityTokenDiscountBps: r.communityTokenDiscountBps as bigint,
          stablecoin: String(r.stablecoin),
          basePrice: r.basePrice as bigint,
          active: Boolean(r.active),
        };
      }
      if (!cancelled) setDetails(next);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [market, client, offers]);

  useEffect(() => {
    if (!market || !client || !ordersData) return;
    let cancelled = false;
    (async () => {
      const next: Record<string, { canOpenDispute: boolean; canSettle: boolean }> = {};
      for (const o of ordersData.orders.filter((x) => x.status === "fulfilled")) {
        const [canOpenDispute, canSettle] = await Promise.all([
          client.readContract({ address: market, abi: ABI, functionName: "canOpenDispute", args: [BigInt(o.orderId)] } as never),
          client.readContract({ address: market, abi: ABI, functionName: "canSettle", args: [BigInt(o.orderId)] } as never),
        ]);
        next[o.orderId] = { canOpenDispute: Boolean(canOpenDispute), canSettle: Boolean(canSettle) };
      }
      if (!cancelled) setFlags(next);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [market, client, ordersData]);

  const run = useCallback(
    async (fn: () => Promise<unknown>) => {
      setMessage(null);
      try {
        await fn();
        setMessageIsError(false);
        setMessage(t.submitted);
        void refetchOffers();
        void refetchOrders();
      } catch {
        setMessageIsError(true);
        setMessage(t.failed);
      }
    },
    [t, refetchOffers, refetchOrders],
  );

  if (!market) return <p>{t.notDeployed}</p>;
  if (!address) return <p>{t.walletDisconnected}</p>;
  const me = address.toLowerCase();

  const buy = async (o: OfferDto, token: string, price: bigint) => {
    if (!client) return;
    const allowance = (await client.readContract({ address: token as `0x${string}`, abi: erc20Abi, functionName: "allowance", args: [address, market] })) as bigint;
    if (allowance < price) await writeContractAsync({ address: token as `0x${string}`, abi: erc20Abi, functionName: "approve", args: [market, price] });
    await writeContractAsync({ address: market, abi: ABI, functionName: "purchase", args: [BigInt(o.offerId), token, "0x"] });
  };

  const doAction = (o: OrderDto, action: OrderAction) => {
    const id = BigInt(o.orderId);
    if (action === "fulfill") return run(() => writeContractAsync({ address: market, abi: ABI, functionName: "markOrderFulfilled", args: [id] }));
    if (action === "settle") return run(() => writeContractAsync({ address: market, abi: ABI, functionName: "settleOrder", args: [id] }));
    return run(() => writeContractAsync({ address: market, abi: ABI, functionName: "openOrderDispute", args: [id, evidence[o.orderId] ?? ""] }));
  };

  const create = () =>
    run(() =>
      writeContractAsync({
        address: market,
        abi: ABI,
        functionName: "createOffer",
        args: [0, zeroAddress, 0n, BigInt(form.basePrice || "0"), (form.pricingCurrency || zeroAddress) as `0x${string}`, form.acceptToken, form.acceptStable, BigInt(form.discountBps || "0"), (form.stablecoin || zeroAddress) as `0x${string}`, 0n, form.metadataURI],
      }),
    );

  return (
    <div className="space-y-6" data-testid="marketplace">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t.offers}</h2>
        {offers.length === 0 ? <p>{t.noOffers}</p> : null}
        {offers.map((o) => {
          const d = details[o.offerId];
          const isSeller = o.seller === me;
          return (
            <article key={o.id} className="card-tight space-y-2 text-sm" data-testid={`offer-${o.offerId}`}>
              <p>
                #{o.offerId} · {t.seller}: {o.seller}
              </p>
              {d && !d.active ? <p>{t.inactive}</p> : null}
              {d && d.active && !isSeller
                ? paymentOptions(d, communityToken).map((p) => (
                    <button key={p.token} type="button" onClick={() => run(() => buy(o, p.token, p.price))}>
                      {t.buy} · {t.pay} {p.kind === "community-token" ? t.communityToken : t.stablecoin}: {formatUnits(p.price, 6)}
                    </button>
                  ))
                : null}
              {isSeller && d ? (
                <button type="button" onClick={() => run(() => writeContractAsync({ address: market, abi: ABI, functionName: "updateOffer", args: [BigInt(o.offerId), !d.active, 0n] }))}>
                  {d.active ? t.pause : t.resume}
                </button>
              ) : null}
            </article>
          );
        })}
      </section>

      <section className="card-tight space-y-2 text-sm">
        <h2 className="text-lg font-semibold">{t.createTitle}</h2>
        <label>
          {t.basePrice}
          <input value={form.basePrice} onChange={(e) => setForm({ ...form, basePrice: e.target.value })} inputMode="numeric" />
        </label>
        <label>
          {t.pricingCurrency}
          <input value={form.pricingCurrency} onChange={(e) => setForm({ ...form, pricingCurrency: e.target.value })} />
        </label>
        <label>
          <input type="checkbox" checked={form.acceptToken} onChange={(e) => setForm({ ...form, acceptToken: e.target.checked })} /> {t.acceptToken}
        </label>
        <label>
          <input type="checkbox" checked={form.acceptStable} onChange={(e) => setForm({ ...form, acceptStable: e.target.checked })} /> {t.acceptStable}
        </label>
        <label>
          {t.discountBps}
          <input value={form.discountBps} onChange={(e) => setForm({ ...form, discountBps: e.target.value })} inputMode="numeric" />
        </label>
        <label>
          {t.stablecoinAddr}
          <input value={form.stablecoin} onChange={(e) => setForm({ ...form, stablecoin: e.target.value })} />
        </label>
        <label>
          {t.metadataURI}
          <input value={form.metadataURI} onChange={(e) => setForm({ ...form, metadataURI: e.target.value })} />
        </label>
        <button type="button" disabled={!form.basePrice} onClick={create}>
          {t.create}
        </button>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t.myOrders}</h2>
        {ordersData ? (
          <p className="text-sm">
            {t.escrowOpen}: {ordersData.summary.openEscrow} · {t.settledVolume}: {ordersData.summary.settledVolume} · {t.refundedVolume}: {ordersData.summary.refundedVolume} · {t.cancelledRefundVolume}: {ordersData.summary.cancelledRefundVolume} · {t.cancelledSellerVolume}: {ordersData.summary.cancelledSellerVolume}
          </p>
        ) : null}
        {ordersData && ordersData.orders.length === 0 ? <p>{t.noOrders}</p> : null}
        {ordersData?.orders.map((o) => {
          const f = flags[o.orderId] ?? { canOpenDispute: false, canSettle: false };
          const actions = orderActions({ status: o.status, isBuyer: o.buyer === me, isSeller: o.seller === me, ...f });
          return (
            <article key={o.id} className="card-tight space-y-2 text-sm" data-testid={`order-${o.orderId}`}>
              <p>
                #{o.orderId} · {t.status[o.status]} · {t.amount}: {o.amount}
              </p>
              {o.status === "fulfilled" && o.fulfilledAt ? (
                <p>
                  {t.disputeDeadline}: {new Date(disputeDeadline(Math.floor(new Date(o.fulfilledAt).getTime() / 1000)) * 1000).toISOString()}
                </p>
              ) : null}
              {o.buyer === me && (o.status === "escrowed" || o.status === "fulfilled") ? <p data-testid={`refund-path-${o.orderId}`}>{t.refundPath}</p> : null}
              {o.status === "disputed" ? <p>{t.refundDisputed}</p> : null}
              {o.status === "refunded" ? <p>{t.refundDone}</p> : null}
              {o.status === "fulfilled" && o.seller !== me && flags[o.orderId]?.canSettle ? <p>{t.settleSellerOnly}</p> : null}
              {actions.includes("dispute") ? (
                <input aria-label={t.evidenceURI} placeholder={t.evidenceURI} value={evidence[o.orderId] ?? ""} onChange={(e) => setEvidence({ ...evidence, [o.orderId]: e.target.value })} />
              ) : null}
              {actions.map((a) => (
                <button key={a} type="button" onClick={() => doAction(o, a)}>
                  {t[a]}
                </button>
              ))}
            </article>
          );
        })}
      </section>
      {message ? <p role={messageIsError ? "alert" : "status"}>{message}</p> : null}
    </div>
  );
}
