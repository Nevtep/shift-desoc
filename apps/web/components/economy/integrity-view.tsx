"use client";

import { formatUnits } from "viem";

import { useReserveIntegrity } from "../../hooks/useReserveIntegrity";
import { assessIntegrity } from "../../lib/economy/integrity";
import { getEconomyI18n } from "../../lib/i18n-economy";

/**
 * Reserve / supply / Safe / escrow / router accrual integrity (SHI-319 S8). Mount it in the treasury route
 * (`/communities/[id]/economy/treasury`). The status is text first: colour only reinforces it.
 */
export function IntegrityView({ communityId }: { communityId: number }) {
  const t = getEconomyI18n().integrity;
  const data = useReserveIntegrity(communityId);

  if (data.loading) return <p role="status">{t.loading}</p>;

  const fmt = (v: bigint | null) => (v === null ? t.unavailable : data.decimals === null ? v.toString() : formatUnits(v, data.decimals));
  const verdict = assessIntegrity({ reserve: data.reserve, totalSupply: data.totalSupply });
  const a = data.accruals;
  const accrual = (key: string, label: string, value: bigint | null | undefined) => (
    <p data-testid={`accrual-${key}`}>
      {label}: {a.state === "ready" && value !== null && value !== undefined ? fmt(value) : t.unavailable}
    </p>
  );

  return (
    <section className="card-tight space-y-3 text-sm" aria-label={t.title} data-testid="integrity">
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">{t.title}</h2>
        <p>{t.subtitle}</p>
      </header>

      {verdict.status === "breach" ? (
        <div role="alert" data-testid="integrity-status" className="rounded-md border border-red-700 p-3 font-semibold text-red-800">
          <p>{t.breach}</p>
          <p>
            {t.breachDetail} {fmt(verdict.shortfall)} ({t.reserve}: {fmt(data.reserve)} / {t.supply}: {fmt(data.totalSupply)})
          </p>
        </div>
      ) : verdict.status === "covered" ? (
        <p role="status" data-testid="integrity-status" className="font-semibold text-green-800">
          {t.statusLabel}: {t.covered}
        </p>
      ) : (
        <p role="status" data-testid="integrity-status" className="font-semibold">
          {t.statusLabel}: {t.unavailableStatus}
        </p>
      )}

      <div className="space-y-1">
        <p data-testid="integrity-reserve">
          {t.reserve}: {fmt(data.reserve)}
        </p>
        <p data-testid="integrity-supply">
          {t.supply}: {fmt(data.totalSupply)}
        </p>
        <p data-testid="integrity-safe">
          {t.safeBalance}: {fmt(data.safeBalance)}
        </p>
        <p data-testid="integrity-escrow">
          {t.escrows}: {data.escrow === null ? t.unavailable : data.escrow.plans === 0 ? t.noEscrows : fmt(data.escrow.total)}
        </p>
        {accrual("treasury", t.treasuryAccrual, a.state === "ready" ? a.treasury : null)}
        {accrual("positions", t.positionsAllocated, a.state === "ready" ? a.positions : null)}
        {accrual("cohorts", t.cohortsAllocated, a.state === "ready" ? a.cohorts : null)}
        {accrual("unclaimed-positions", t.unclaimedPositions, a.state === "ready" ? a.unclaimedPositions : null)}
        {accrual("unclaimed-cohorts", t.unclaimedCohorts, a.state === "ready" ? a.unclaimedCohorts : null)}
      </div>

      {a.state === "unavailable" ? (
        <p role="status">
          {t.indexerDown}{" "}
          <button type="button" className="underline" onClick={data.refetch}>
            {t.retry}
          </button>
        </p>
      ) : null}
    </section>
  );
}
