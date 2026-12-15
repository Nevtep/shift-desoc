"use client";

import { useCallback, useEffect, useState } from "react";
import { formatUnits, type Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";

import housingArtifact from "../../abis/HousingManager.json" assert { type: "json" };
import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useCommunityTokenOnchain } from "../../hooks/useCommunityTokenData";
import { useHousingData } from "../../hooks/useHousingData";
import { cancelBlockReason, dateToUnix, encodeStayParams, refundPreview, reservationActions, stayQuote, validateStay, type ReservationDto, type UnitDto } from "../../lib/commerce/housing";
import { getHousingI18n } from "../../lib/i18n-commerce-housing";
import { CheckoutButton } from "./checkout-button";
import { Input } from "../ui/input";

const HOUSING_ABI = housingArtifact.abi as Abi;
const MARKET_ABI = marketplaceArtifact.abi as Abi;

export function HousingPanel({ communityId }: { communityId: number }) {
  const t = getHousingI18n();
  const chainId = useChainId();
  const { address } = useAccount();
  const client = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const housing = modules?.housingManager as `0x${string}` | undefined;
  const market = modules?.marketplace as `0x${string}` | undefined;
  const { data, refetch } = useHousingData(communityId, address);
  const [dates, setDates] = useState<Record<string, { in: string; out: string }>>({});
  const [offerByUnit, setOfferByUnit] = useState<Record<string, string | null>>({});
  const { state: tokenState } = useCommunityTokenOnchain(modules?.communityToken);
  const dec = tokenState?.decimals ?? null;
  const fmt = (v: bigint) => (dec === null ? v.toString() : formatUnits(v, dec));
  const [message, setMessage] = useState<string | null>(null);
  const [messageIsError, setMessageIsError] = useState(false);
  const [refunds, setRefunds] = useState<Record<string, { refund: bigint; retained: bigint; bps: bigint } | "unavailable">>({});

  useEffect(() => {
    if (!housing || !client || !data || !address) return;
    let cancelled = false;
    (async () => {
      const next: typeof refunds = {};
      for (const r of data.reservations.filter((x) => x.status === "pending" && x.guest === address.toLowerCase())) {
        try {
          const [res, bps] = await Promise.all([
            client.readContract({ address: housing, abi: HOUSING_ABI, functionName: "getReservation", args: [BigInt(r.reservationId)] } as never) as Promise<{ totalPrice: bigint }>,
            client.readContract({ address: housing, abi: HOUSING_ABI, functionName: "getCancellationRefundBps", args: [BigInt(r.reservationId)] } as never) as Promise<bigint>,
          ]);
          next[r.reservationId] = { ...refundPreview(res.totalPrice, bps), bps };
        } catch {
          next[r.reservationId] = "unavailable";
        }
      }
      if (!cancelled) setRefunds(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [housing, client, data, address]);

  useEffect(() => {
    if (!market || !housing || !client || !data) return;
    let cancelled = false;
    (async () => {
      const next = (await client.readContract({ address: market, abi: MARKET_ABI, functionName: "nextOfferId" } as never)) as bigint;
      const found: Record<string, string | null> = Object.fromEntries(data.units.map((u) => [u.unitId, null]));
      // One multicall over every offer id (newest first), not a sequential getOffer RPC per id.
      const ids: bigint[] = [];
      for (let id = next - 1n; id >= 1n; id--) ids.push(id);
      const results = ids.length
        ? ((await client.multicall({ contracts: ids.map((id) => ({ address: market, abi: MARKET_ABI, functionName: "getOffer", args: [id] })), allowFailure: true } as never)) as Array<{ status: string; result?: Record<string, unknown> }>)
        : [];
      results.forEach((r, i) => {
        const o = r.status === "success" ? r.result : undefined;
        if (!o) return;
        const unit = String(o.productId);
        if (Number(o.kind) === 1 && String(o.productContract).toLowerCase() === housing.toLowerCase() && o.active && unit in found && found[unit] === null) found[unit] = ids[i].toString();
      });
      if (!cancelled) setOfferByUnit(found);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [market, housing, client, data]);

  const run = useCallback(
    async (fn: () => Promise<unknown>) => {
      setMessage(null);
      try {
        await fn();
        setMessageIsError(false);
        setMessage(t.submitted);
        void refetch();
      } catch {
        setMessageIsError(true);
        setMessage(t.failed);
      }
    },
    [t, refetch],
  );

  if (!housing || !market) return <p>{t.notDeployed}</p>;
  if (!address) return <p>{t.walletDisconnected}</p>;
  const me = address.toLowerCase();
  const now = Math.floor(Date.now() / 1000);

  const reservationAction = (r: ReservationDto, fn: "checkIn" | "checkOut" | "cancel") =>
    run(() => writeContractAsync({ address: housing, abi: HOUSING_ABI, functionName: fn === "cancel" ? "cancelReservation" : fn, args: [BigInt(r.reservationId)] }));

  return (
    <div className="space-y-6" data-testid="housing">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t.units}</h2>
        {data && data.units.length === 0 ? <p>{t.noUnits}</p> : null}
        {data?.units.map((u) => {
          const d = dates[u.unitId] ?? { in: "", out: "" };
          const cin = dateToUnix(d.in);
          const cout = dateToUnix(d.out);
          const error = cin !== null && cout !== null ? validateStay(cin, cout) : null;
          const quote = cin !== null && cout !== null && !error ? stayQuote(BigInt(u.basePrice), cin, cout) : null;
          const offerId = offerByUnit[u.unitId];
          return (
            <article key={u.id} className="card-tight space-y-2 text-sm" data-testid={`unit-${u.unitId}`}>
              <p>
                #{u.unitId} · {t.owner}: {u.owner} · {t.nightly}: {fmt(BigInt(u.basePrice))}
              </p>
              {!u.active ? <p>{t.paused}</p> : null}
              {u.active ? (
                <div className="space-y-1">
                  <label>
                    {t.checkIn}
                    <Input type="date" value={d.in} onChange={(e) => setDates({ ...dates, [u.unitId]: { ...d, in: e.target.value } })} />
                  </label>
                  <label>
                    {t.checkOut}
                    <Input type="date" value={d.out} onChange={(e) => setDates({ ...dates, [u.unitId]: { ...d, out: e.target.value } })} />
                  </label>
                  {error ? <p role="alert">{t.errors[error]}</p> : null}
                  {quote ? (
                    <p>
                      {t.quote}: {fmt(quote.total)} ({quote.nights} {t.nights})
                    </p>
                  ) : null}
                  {quote && cin !== null && cout !== null && offerId ? (
                    <CheckoutButton communityId={communityId} offerId={offerId} price={quote.total} params={encodeStayParams(cin, cout)} />
                  ) : (
                    <p>{!quote ? t.bookReasons["invalid-dates"] : offerId === null ? t.bookReasons["no-offer"] : t.bookReasons["invalid-dates"]}</p>
                  )}
                </div>
              ) : null}
            </article>
          );
        })}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t.myReservations}</h2>
        {data && data.reservations.length === 0 ? <p>{t.noReservations}</p> : null}
        {data?.reservations.map((r) => {
          const stateInput = { status: r.status, isGuest: r.guest === me, now, checkIn: Number(r.checkInDate) };
          const actions = reservationActions(stateInput);
          const cancelState = { show: stateInput.isGuest && (r.status === "pending" || r.status === "checked_in"), reason: cancelBlockReason(stateInput) };
          return (
            <article key={r.id} className="card-tight space-y-1 text-sm" data-testid={`reservation-${r.reservationId}`}>
              <p>
                #{r.reservationId} · unit {r.unitId} · {t.status[r.status]} · {new Date(Number(r.checkInDate) * 1000).toISOString().slice(0, 10)} → {new Date(Number(r.checkOutDate) * 1000).toISOString().slice(0, 10)}
              </p>
              {refunds[r.reservationId] === "unavailable" ? <p data-testid={`refund-unavailable-${r.reservationId}`}>{t.refundUnavailable}</p> : null}
              {refunds[r.reservationId] && refunds[r.reservationId] !== "unavailable" ? (
                <p data-testid={`refund-preview-${r.reservationId}`}>
                  {t.refundIfCancelled}: {fmt((refunds[r.reservationId] as { refund: bigint }).refund)} ({String((refunds[r.reservationId] as { bps: bigint }).bps / 100n)}%) · {fmt((refunds[r.reservationId] as { retained: bigint }).retained)} {t.refundRetained}
                </p>
              ) : null}
              {r.status === "refunded" ? <p>{t.refundRefunded}</p> : null}
              {actions.map((a) => (
                <button key={a} type="button" onClick={() => reservationAction(r, a)}>
                  {a === "checkIn" ? t.doCheckIn : a === "checkOut" ? t.doCheckOut : t.cancel}
                </button>
              ))}
              {cancelState.show && !actions.includes("cancel") ? (
                <>
                  <button type="button" disabled aria-describedby={`cancel-reason-${r.reservationId}`}>
                    {t.cancel}
                  </button>
                  <p id={`cancel-reason-${r.reservationId}`}>{cancelState.reason ? t.cancelReasons[cancelState.reason] : null}</p>
                </>
              ) : null}
              {actions.includes("cancel") ? <p>{t.cancelHint}</p> : null}
            </article>
          );
        })}
      </section>
      {message ? <p role={messageIsError ? "alert" : "status"}>{message}</p> : null}
    </div>
  );
}
