"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { formatEther, zeroAddress, type Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";

import disputesArtifact from "../../abis/CommerceDisputes.json" assert { type: "json" };
import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useCommunityTokenOnchain } from "../../hooks/useCommunityTokenData";
import { useMarketplaceOffers, useMarketplaceOrders } from "../../hooks/useMarketplaceData";
import { describeOrderPayment, disputeDeadline, disputeFeeOwed, formatOfferPrice, orderActions, type OrderAction, type OrderDto } from "../../lib/commerce/marketplace";
import { getMarketplaceI18n } from "../../lib/i18n-commerce-marketplace";
import { CheckoutButton } from "./checkout-button";
import { Input } from "../ui/input";

const ABI = marketplaceArtifact.abi as Abi;

type OnchainOffer = { basePrice: bigint; active: boolean; kind: number };
type OrderFlags = { canOpenDispute: boolean; canSettle: boolean; refundBps: number; feePayer: number; buyerFeeShareBps: number };
type Arbitration = { hasArbitrator: boolean; cost: bigint | null };

const NO_FLAGS: OrderFlags = { canOpenDispute: false, canSettle: false, refundBps: 0, feePayer: 0, buyerFeeShareBps: 0 };

export function MarketplacePanel({ communityId }: { communityId: number }) {
  const t = getMarketplaceI18n();
  const chainId = useChainId();
  const { address } = useAccount();
  const client = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const market = modules?.marketplace as `0x${string}` | undefined;
  const communityToken = modules?.communityToken as string | undefined;
  const { state: tokenState } = useCommunityTokenOnchain(communityToken);
  const { offers, refetch: refetchOffers } = useMarketplaceOffers(communityId);
  const { data: ordersData, refetch: refetchOrders } = useMarketplaceOrders(communityId, address);
  const [details, setDetails] = useState<Record<string, OnchainOffer>>({});
  const [flags, setFlags] = useState<Record<string, OrderFlags>>({});
  const [arbitration, setArbitration] = useState<Arbitration | null>(null);
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [messageIsError, setMessageIsError] = useState(false);

  useEffect(() => {
    if (!market || !client) return;
    let cancelled = false;
    (async () => {
      // One multicall for the visible offers, so price and kind are read once per offers change.
      const list = offers.slice(0, 30);
      const results = await client.multicall({ contracts: list.map((o) => ({ address: market, abi: ABI, functionName: "getOffer", args: [BigInt(o.offerId)] })), allowFailure: true } as never);
      const next: Record<string, OnchainOffer> = {};
      list.forEach((o, i) => {
        const r = (results as Array<{ status: string; result?: Record<string, unknown> }>)[i];
        if (r?.status === "success" && r.result) next[o.offerId] = { basePrice: r.result.basePrice as bigint, active: Boolean(r.result.active), kind: Number(r.result.kind) };
      });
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
      const fulfilled = ordersData.orders.filter((x) => x.status === "fulfilled");
      const calls = fulfilled.flatMap((o) => ["canOpenDispute", "canSettle", "orderPolicies"].map((functionName) => ({ address: market, abi: ABI, functionName, args: [BigInt(o.orderId)] })));
      const res = (calls.length ? await client.multicall({ contracts: calls, allowFailure: true } as never) : []) as Array<{ status: string; result?: unknown }>;
      const next: Record<string, OrderFlags> = {};
      fulfilled.forEach((o, i) => {
        const [open, settle, policy] = [res[i * 3], res[i * 3 + 1], res[i * 3 + 2]];
        const p = (policy?.status === "success" ? policy.result : null) as readonly [number, number, number] | null;
        next[o.orderId] = { canOpenDispute: open?.status === "success" && Boolean(open.result), canSettle: settle?.status === "success" && Boolean(settle.result), refundBps: Number(p?.[0] ?? 0), feePayer: Number(p?.[1] ?? 0), buyerFeeShareBps: Number(p?.[2] ?? 0) };
      });
      if (!cancelled) setFlags(next);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [market, client, ordersData]);

  // Arbitrator and fee are community-wide: read once per marketplace, not per order.
  useEffect(() => {
    if (!market || !client) return;
    let cancelled = false;
    (async () => {
      const disputes = (await client.readContract({ address: market, abi: ABI, functionName: "commerceDisputes" } as never)) as `0x${string}`;
      const [arb, cost] = (await client.multicall({
        contracts: [
          { address: disputes, abi: disputesArtifact.abi as Abi, functionName: "arbitrator" },
          { address: disputes, abi: disputesArtifact.abi as Abi, functionName: "arbitrationCost" },
        ],
        allowFailure: true,
      } as never)) as Array<{ status: string; result?: unknown }>;
      const arbitrator = arb?.status === "success" ? String(arb.result).toLowerCase() : zeroAddress;
      if (!cancelled) setArbitration({ hasArbitrator: arbitrator !== zeroAddress, cost: cost?.status === "success" ? (cost.result as bigint) : null });
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [market, client]);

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

  const doAction = (o: OrderDto, action: OrderAction) => {
    const id = BigInt(o.orderId);
    if (action === "fulfill") return run(() => writeContractAsync({ address: market, abi: ABI, functionName: "markOrderFulfilled", args: [id] }));
    if (action === "settle") return run(() => writeContractAsync({ address: market, abi: ABI, functionName: "settleOrder", args: [id] }));
    if (action === "claimPolicyRefund") return run(() => writeContractAsync({ address: market, abi: ABI, functionName: "claimPolicyRefund", args: [id] }));
    // openOrderDispute is payable: the buyer must send their share of the arbitration fee (BUYER: all, SPLIT: share, COMMUNITY: none).
    const f = flags[o.orderId] ?? NO_FLAGS;
    const value = arbitration?.cost == null ? 0n : disputeFeeOwed({ feePayer: f.feePayer, buyerFeeShareBps: f.buyerFeeShareBps, cost: arbitration.cost });
    return run(() => writeContractAsync({ address: market, abi: ABI, functionName: "openOrderDispute", args: [id, evidence[o.orderId] ?? ""], value } as never));
  };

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
              {d && d.kind === 0 ? (
                <p data-testid={`offer-price-${o.offerId}`}>
                  {t.price}: {tokenState?.decimals == null ? t.priceUnavailable : `${formatOfferPrice(d.basePrice, tokenState.decimals)} ${tokenState.symbol}`}
                </p>
              ) : null}
              {d && d.kind !== 0 ? <p>{t.housingOffer}</p> : null}
              {d && d.active && d.kind === 0 && !isSeller && tokenState?.decimals != null ? <CheckoutButton communityId={communityId} offerId={o.offerId} price={d.basePrice} /> : null}
            </article>
          );
        })}
      </section>

      <p className="text-sm">
        {t.adminOnlyHint}{" "}
        <Link className="underline" href={`/communities/${communityId}/commerce/marketplace/admin` as never}>
          {t.adminLink}
        </Link>
      </p>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t.myOrders}</h2>
        {ordersData ? (
          <p className="text-sm">
            {t.escrowOpen}: {ordersData.summary.openEscrow} · {t.settledVolume}: {ordersData.summary.settledVolume} · {t.refundedVolume}: {ordersData.summary.refundedVolume} · {t.cancelledRefundVolume}: {ordersData.summary.cancelledRefundVolume} · {t.cancelledSellerVolume}: {ordersData.summary.cancelledSellerVolume}
          </p>
        ) : null}
        {ordersData && ordersData.orders.length === 0 ? <p>{t.noOrders}</p> : null}
        {ordersData?.orders.map((o) => {
          const f = flags[o.orderId] ?? NO_FLAGS;
          const hasArbitrator = arbitration?.hasArbitrator ?? true;
          const actions = orderActions({ status: o.status, isBuyer: o.buyer === me, isSeller: o.seller === me, isConnected: true, canOpenDispute: f.canOpenDispute, canSettle: f.canSettle, canClaimPolicyRefund: f.canOpenDispute && f.refundBps > 0, hasArbitrator });
          const feeOwed = arbitration?.cost == null ? null : disputeFeeOwed({ feePayer: f.feePayer, buyerFeeShareBps: f.buyerFeeShareBps, cost: arbitration.cost });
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
              {o.status === "fulfilled" && flags[o.orderId]?.canSettle ? <p>{t.settleAnyone}</p> : null}
              {describeOrderPayment(o.paymentToken, communityToken) === "legacy" ? <p data-testid={`legacy-${o.orderId}`}>{t.legacyPayment}</p> : null}
              {o.buyer === me && o.status === "fulfilled" && f.canOpenDispute && !hasArbitrator ? <p data-testid={`no-arbitrator-${o.orderId}`}>{t.noArbitrator}</p> : null}
              {actions.includes("dispute") && feeOwed !== null ? (
                <p data-testid={`dispute-fee-${o.orderId}`}>
                  {t.arbitrationFee}: {formatEther(feeOwed)} ETH
                </p>
              ) : null}
              {actions.includes("dispute") ? (
                <Input aria-label={t.evidenceURI} placeholder={t.evidenceURI} value={evidence[o.orderId] ?? ""} onChange={(e) => setEvidence({ ...evidence, [o.orderId]: e.target.value })} />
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
