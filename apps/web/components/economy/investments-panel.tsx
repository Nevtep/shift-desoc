"use client";

import { useState } from "react";
import type { Abi } from "viem";
import { useAccount, useChainId } from "wagmi";

import investmentCohortManagerArtifact from "../../abis/InvestmentCohortManager.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useInvestments } from "../../hooks/useInvestments";
import { metadataToBytes, parseWeight, totalsByCohort } from "../../lib/economy/investments";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";

const ICM_ABI = investmentCohortManagerArtifact.abi as Abi;

export function InvestmentsPanel({ communityId }: { communityId: number }) {
  const t = getEconomyI18n();
  const chainId = useChainId();
  const { address } = useAccount();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const [mineOnly, setMineOnly] = useState(false);
  const { items, isLoading, isError, refetch } = useInvestments(communityId, mineOnly ? address : undefined);

  const labels: ModuleCallFormLabels = {
    title: t.investments.issueTitle,
    submitDirect: t.investments.submitIssue,
    submitGovernance: t.investments.submitIssueGov,
    authorityVerified: t.common.authorityVerified,
    authorityGovernance: t.common.authorityGovernance,
    authorityChecking: t.common.authorityChecking,
    walletDisconnected: t.common.walletDisconnected,
    moduleMissing: t.common.moduleMissing,
    success: t.common.success,
    draftSaved: t.common.draftSaved,
    draftFailed: t.common.draftFailed,
    governanceLink: t.common.governanceLink,
  };
  const mine = address ? totalsByCohort(items, address) : [];

  return (
    <div className="space-y-6">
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
                #{m.cohortId}: {m.weight} ({m.tokens})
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
                  <td>{i.weight}</td>
                  <td>{i.txHash.slice(0, 10)}…</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>

      <ModuleCallForm
        communityId={communityId}
        targetId="investmentCohortManager"
        target={modules?.investmentCohortManager}
        accessManager={modules?.accessManager}
        abi={ICM_ABI}
        functionName="issueInvestment"
        labels={labels}
        fields={[
          { name: "to", label: t.investments.to, kind: "address", defaultValue: address ?? "" },
          { name: "cohortId", label: t.investments.cohortId, kind: "uint" },
          { name: "weight", label: t.investments.weight, kind: "number", defaultValue: "1" },
          { name: "metadata", label: t.investments.metadata, kind: "text" },
        ]}
        buildArgs={(v) => [v.to, v.cohortId, parseWeight(v.weight), metadataToBytes(String(v.metadata ?? ""))]}
        summary={(v) => `${t.investments.summary} #${String(v.cohortId)} → ${String(v.to)}`}
        onSuccess={() => void refetch()}
      />
    </div>
  );
}
