"use client";

import Link from "next/link";
import type { Route } from "next";
import { useChainId } from "wagmi";

import { VerifierReputation } from "./verifier-reputation";
import { VerifierStatusChip } from "./verifier-status-chip";
import { useVerifierDetail } from "../../hooks/useVerifiers";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { getI18n } from "../../lib/i18n";
import { communityVerifiersPath, shortAddress } from "../../lib/verifiers/roster";

export function VerifierDetailView({ communityId, address }: { communityId: number; address: string }) {
  const t = getI18n().verifiers;
  const chainId = useChainId();
  const { data, isLoading, isError, error } = useVerifierDetail(communityId, address);

  const back = (
    <Link className="text-sm underline" href={communityVerifiersPath(communityId) as Route}>
      {t.detail.backToRoster}
    </Link>
  );

  if (isLoading) return <p className="text-sm text-muted-foreground">{t.loading}</p>;
  if (isError || !data) {
    const notFound = error instanceof Error && error.message.includes("404");
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-muted-foreground">
          {notFound ? t.detail.notFound : t.loadFailed}
        </p>
        {back}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {back}
      <header className="card-tight space-y-2">
        <p className="font-mono text-sm break-all">{data.verifier}</p>
        {data.item ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <VerifierStatusChip status={data.item.status} />
            <span>
              {t.detail.currentPower}: <strong>{data.item.power}</strong>
            </span>
            {data.item.banReasonCid && data.item.status === "BANNED" ? (
              <span>
                {t.detail.banReason}: <span className="font-mono text-xs">{data.item.banReasonCid}</span>
              </span>
            ) : null}
          </div>
        ) : null}
      </header>

      <VerifierReputation reputation={data.reputation} />

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-primary">{t.detail.history}</h2>
        {data.history.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t.detail.historyEmpty}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[32rem] text-left text-sm">
              <tbody>
                {data.history.map((ev) => (
                  <tr key={ev.id} className="border-t border-border align-top">
                    <td className="py-2 pr-3">{t.detail.kind[ev.kind]}</td>
                    <td className="py-2 pr-3">
                      {ev.amount !== null
                        ? ev.amount
                        : ev.oldPower !== null && ev.newPower !== null
                          ? `${ev.oldPower} → ${ev.newPower}`
                          : "—"}
                    </td>
                    <td className="py-2 pr-3 font-mono text-xs">{ev.reasonCid || "—"}</td>
                    <td className="py-2 pr-3 text-xs text-muted-foreground">
                      {new Date(ev.occurredAt).toISOString().slice(0, 10)}
                    </td>
                    <td className="py-2">
                      <a
                        className="font-mono text-xs underline"
                        href={txExplorerUrl(chainId, ev.txHash)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {shortAddress(ev.txHash)}
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
