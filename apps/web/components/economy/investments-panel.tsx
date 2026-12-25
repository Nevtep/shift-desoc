"use client";

import Link from "next/link";
import type { Route } from "next";
import { useState } from "react";
import { useAccount } from "wagmi";

import { useInvestments, useInvestmentTokenDecimals } from "../../hooks/useInvestments";
import { formatCohortAmount } from "../../lib/economy/cohorts";
import { totalsByCohort } from "../../lib/economy/investments";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { InvestorVotesPanel } from "./investor-votes-panel";

/** Investments in the rounds (one SBT per investment) and the investor votes. Investing happens on a round page. */
export function InvestmentsPanel({ communityId }: { communityId: number }) {
  const t = getEconomyI18n();
  const { address } = useAccount();
  const [mineOnly, setMineOnly] = useState(false);
  const { items, isLoading, isError, refetch } = useInvestments(communityId, mineOnly ? address : undefined);
  const decimals = useInvestmentTokenDecimals(communityId);
  const amount = (raw: string) => formatCohortAmount(raw, decimals);

  const mine = address ? totalsByCohort(items, address) : [];
  const round = (cohortId: number) => `/communities/${communityId}/economy/cohorts/${cohortId}` as Route;

  return (
    <div className="space-y-6">
      <p className="text-sm">
        <Link className="underline" href={`/communities/${communityId}/economy/cohorts` as Route}>
          {t.investments.roundsLink}
        </Link>
      </p>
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
                <Link className="underline" href={round(m.cohortId)}>
                  #{m.cohortId}
                </Link>
                : {amount(m.amount.toString())} ({m.tokens})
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
                <th>{t.investments.colAmount}</th>
                <th>{t.investments.colTx}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td>
                    #{i.tokenId}
                    {i.endedAt ? ` · ${t.investments.ended}` : ""}
                  </td>
                  <td>
                    <Link className="underline" href={round(i.cohortId)}>
                      #{i.cohortId}
                    </Link>
                  </td>
                  <td>{i.investor}</td>
                  <td>{amount(i.amount)}</td>
                  <td>{i.txHash.slice(0, 10)}…</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
      <InvestorVotesPanel communityId={communityId} />
    </div>
  );
}
