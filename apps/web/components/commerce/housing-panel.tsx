"use client";

import { useCallback, useEffect, useState } from "react";
import { erc20Abi, formatUnits, type Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";

import housingArtifact from "../../abis/HousingManager.json" assert { type: "json" };
import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useHousingData } from "../../hooks/useHousingData";
import { dateToUnix, encodeStayParams, refundPreview, reservationActions, stayQuote, validateStay, type ReservationDto, type UnitDto } from "../../lib/commerce/housing";
import { getHousingI18n } from "../../lib/i18n-commerce-housing";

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
  const [stake, setStake] = useState<Record<string, string>>({});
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

  const findHousingOffer = async (unitId: string): Promise<bigint | null> => {
    if (!client) return null;
    const next = (await client.readContract({ address: market, abi: MARKET_ABI, functionName: "nextOfferId" } as never)) as bigint;
    for (let id = next - 1n; id >= 1n && id > next - 60n; id--) {
      const o = (await client.readContract({ address: market, abi: MARKET_ABI, functionName: "getOffer", args: [id] } as never)) as Record<string, unknown>;
      if (Number(o.kind) === 1 && String(o.productContract).toLowerCase() === housing.toLowerCase() && String(o.productId) === unitId && o.active) return id;
    }
    return null;
  };

  const book = async (u: UnitDto, checkIn: number, checkOut: number) => {
    if (!client) return;
    const offerId = await findHousingOffer(u.unitId);
    if (offerId === null) throw new Error("no-offer");
    const stable = (await client.readContract({ address: housing, abi: HOUSING_ABI, functionName: "stablecoin" } as never)) as `0x${string}`;
    const params = encodeStayParams(checkIn, checkOut);
    const total = stayQuote(BigInt(u.basePrice), checkIn, checkOut).total;
    const allowance = (await client.readContract({ address: stable, abi: erc20Abi, functionName: "allowance", args: [address, market] })) as bigint;
    if (allowance < total) await writeContractAsync({ address: stable, abi: erc20Abi, functionName: "approve", args: [market, total] });
    await writeContractAsync({ address: market, abi: MARKET_ABI, functionName: "purchase", args: [offerId, stable, params] });
  };

  const stakeFor = async (u: UnitDto, amount: bigint) => {
    if (!client) return;
    const stable = (await client.readContract({ address: housing, abi: HOUSING_ABI, functionName: "stablecoin" } as never)) as `0x${string}`;
    const allowance = (await client.readContract({ address: stable, abi: erc20Abi, functionName: "allowance", args: [address, housing] })) as bigint;
    if (allowance < amount) await writeContractAsync({ address: stable, abi: erc20Abi, functionName: "approve", args: [housing, amount] });
    await writeContractAsync({ address: housing, abi: HOUSING_ABI, functionName: "stakeForUnit", args: [BigInt(u.unitId), amount] });
  };

  const reservationAction = (r: ReservationDto, fn: "checkIn" | "checkOut") =>
    run(() => writeContractAsync({ address: housing, abi: HOUSING_ABI, functionName: fn, args: [BigInt(r.reservationId)] }));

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
          const isOwner = u.owner === me;
          const amount = (() => {
            try {
              return stake[u.unitId] ? BigInt(stake[u.unitId]) : 0n;
            } catch {
              return 0n;
            }
          })();
          return (
            <article key={u.id} className="card-tight space-y-2 text-sm" data-testid={`unit-${u.unitId}`}>
              <p>
                #{u.unitId} · {t.owner}: {u.owner} · {t.nightly}: {formatUnits(BigInt(u.basePrice), 6)} · {t.staked}: {u.stakedBacking}
              </p>
              {!u.active ? <p>{t.paused}</p> : null}
              {u.active && !isOwner ? (
                <div className="space-y-1">
                  <label>
                    {t.checkIn}
                    <input type="date" value={d.in} onChange={(e) => setDates({ ...dates, [u.unitId]: { ...d, in: e.target.value } })} />
                  </label>
                  <label>
                    {t.checkOut}
                    <input type="date" value={d.out} onChange={(e) => setDates({ ...dates, [u.unitId]: { ...d, out: e.target.value } })} />
                  </label>
                  {error ? <p role="alert">{t.errors[error]}</p> : null}
                  {quote ? (
                    <p>
                      {t.quote}: {formatUnits(quote.total, 6)} ({quote.nights} {t.nights})
                    </p>
                  ) : null}
                  <button type="button" disabled={!quote} onClick={() => quote && cin !== null && cout !== null && run(() => book(u, cin, cout))}>
                    {t.book}
                  </button>
                </div>
              ) : null}
              {isOwner ? (
                <button type="button" onClick={() => run(() => writeContractAsync({ address: housing, abi: HOUSING_ABI, functionName: "updateUnit", args: [BigInt(u.unitId), !u.active, 0n] }))}>
                  {u.active ? t.pause : t.resume}
                </button>
              ) : null}
              <div className="space-y-1">
                <input aria-label={t.stakeAmount} placeholder={t.stakeAmount} inputMode="numeric" value={stake[u.unitId] ?? ""} onChange={(e) => setStake({ ...stake, [u.unitId]: e.target.value })} />
                <button type="button" disabled={amount <= 0n} onClick={() => run(() => stakeFor(u, amount))}>
                  {t.stake}
                </button>
                <button type="button" disabled={amount <= 0n} onClick={() => run(() => writeContractAsync({ address: housing, abi: HOUSING_ABI, functionName: "unstakeFromUnit", args: [BigInt(u.unitId), amount] }))}>
                  {t.unstake}
                </button>
              </div>
            </article>
          );
        })}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t.myReservations}</h2>
        {data && data.reservations.length === 0 ? <p>{t.noReservations}</p> : null}
        {data?.reservations.map((r) => {
          const actions = reservationActions({ status: r.status, isGuest: r.guest === me, now, checkIn: Number(r.checkInDate) });
          return (
            <article key={r.id} className="card-tight space-y-1 text-sm" data-testid={`reservation-${r.reservationId}`}>
              <p>
                #{r.reservationId} · unit {r.unitId} · {t.status[r.status]} · {new Date(Number(r.checkInDate) * 1000).toISOString().slice(0, 10)} → {new Date(Number(r.checkOutDate) * 1000).toISOString().slice(0, 10)}
              </p>
              {refunds[r.reservationId] === "unavailable" ? <p data-testid={`refund-unavailable-${r.reservationId}`}>{t.refundUnavailable}</p> : null}
              {refunds[r.reservationId] && refunds[r.reservationId] !== "unavailable" ? (
                <p data-testid={`refund-preview-${r.reservationId}`}>
                  {t.refundIfCancelled}: {formatUnits((refunds[r.reservationId] as { refund: bigint }).refund, 6)} ({String((refunds[r.reservationId] as { bps: bigint }).bps / 100n)}%) · {formatUnits((refunds[r.reservationId] as { retained: bigint }).retained, 6)} {t.refundRetained}
                </p>
              ) : null}
              {r.status === "pending" && r.guest === me ? <p>{t.refundNoCancel}</p> : null}
              {r.status === "refunded" ? <p>{t.refundRefunded}</p> : null}
              {actions.map((a) => (
                <button key={a} type="button" onClick={() => reservationAction(r, a)}>
                  {a === "checkIn" ? t.doCheckIn : t.doCheckOut}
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
