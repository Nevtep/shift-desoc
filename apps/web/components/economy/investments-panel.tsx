"use client";

import { useState } from "react";
import { useAccount } from "wagmi";

import { useInvestments } from "../../hooks/useInvestments";
import { investmentWeight, totalsByCohort } from "../../lib/economy/investments";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { InvestCard } from "./invest-card";

export function InvestmentsPanel({ communityId }: { communityId: number }) {
  const t = getEconomyI18n();
  const { address } = useAccount();
  const [mineOnly, setMineOnly] = useState(false);
  const { items, isLoading, isError, refetch } = useInvestments(communityId, mineOnly ? address : undefined);

  const mine = address ? totalsByCohort(items, address) : [];

  return (
    <div className="space-y-6">
      <InvestCard communityId={communityId} />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={mineOnly} disabled={!address} onChange={(e) => setMineOnly(e.target.checked)} />
        {t.investments.mineOnly}
      </label>
      {mine.length > 0 ? (
        <section className="card-tight text-sm" aria-label={t.investments.myTotals}>
          <h3 className="font-semibold">{t.investments.myTotals}</h3>
          <ul>
            {mine.map((m) => (
              <li key={m.cohortId} data-testid={`my-cohort-${m.cohortId}`}>
                #{m.cohortId}: {String(m.weight)} ({m.tokens})
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="card-tight overflow-x-auto">
        {isLoading ? <p>{t.common.loading}</p> : null}
        {isError ? (
          <p role="alert">
            {t.common.indexerError}{" "}
            <button className="underline" onClick={() => void refetch()}>
              ↻
            </button>
          </p>
        ) : null}
        {!isLoading && !isError && items.length === 0 ? <p>{t.common.empty}</p> : null}
        {items.length > 0 ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left">
                <th>{t.investments.colToken}</th>
                <th>{t.investments.colCohort}</th>
                <th>{t.investments.colInvestor}</th>
                <th>{t.investments.colWeight}</th>
                <th>{t.investments.colTx}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td>#{i.tokenId}</td>
                  <td>#{i.cohortId}</td>
                  <td>{i.investor}</td>
                  <td>{investmentWeight(i)}</td>
                  <td>{i.txHash.slice(0, 10)}…</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
    </div>
  );
}
