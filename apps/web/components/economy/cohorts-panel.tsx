"use client";

import { useState } from "react";
import { useChainId } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useCohortDetail, useCohorts } from "../../hooks/useCohorts";
import { useInvestmentTokenDecimals } from "../../hooks/useInvestments";
import { cohortCaps, cohortStatus, formatCohortAmount, formatRecoveryTarget, toTermsHash } from "../../lib/economy/cohorts";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";
import investmentCohortManagerArtifact from "../../abis/InvestmentCohortManager.json" assert { type: "json" };
import type { Abi } from "viem";

const ICM_ABI = investmentCohortManagerArtifact.abi as Abi;

export function CohortsPanel({ communityId }: { communityId: number }) {
  const t = getEconomyI18n();
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { cohorts, isLoading, isError, refetch } = useCohorts(communityId);
  const [selected, setSelected] = useState<number | null>(null);
  const { detail } = useCohortDetail(communityId, selected);
  const tokenDecimals = useInvestmentTokenDecimals(communityId);

  const baseLabels = {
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
  const createLabels: ModuleCallFormLabels = {
    ...baseLabels,
    title: t.cohorts.createTitle,
    submitDirect: t.cohorts.submitCreate,
    submitGovernance: t.cohorts.submitCreateGov,
  };
  const toggleLabels: ModuleCallFormLabels = {
    ...baseLabels,
    title: t.cohorts.toggleTitle,
    submitDirect: t.cohorts.submitToggle,
    submitGovernance: t.cohorts.submitToggleGov,
  };
  const statusLabel = { active: t.cohorts.statusActive, inactive: t.cohorts.statusInactive, completed: t.cohorts.statusCompleted };

  return (
    <div className="space-y-6">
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
        {!isLoading && !isError && cohorts.length === 0 ? <p>{t.common.empty}</p> : null}
        {cohorts.length > 0 ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left">
                <th>{t.cohorts.colId}</th>
                <th>{t.cohorts.colRoi}</th>
                <th>{t.cohorts.colInvested}</th>
                <th>{t.cohorts.colRecovered}</th>
                <th>{t.cohorts.colProgress}</th>
                <th>{t.cohorts.colStatus}</th>
              </tr>
            </thead>
            <tbody>
              {cohorts.map((c) => (
                <tr key={c.id} className="cursor-pointer" onClick={() => setSelected(c.cohortId)} data-testid={`cohort-row-${c.cohortId}`}>
                  <td>#{c.cohortId}</td>
                  <td>{formatRecoveryTarget(c.targetRoiBps)}</td>
                  <td>{formatCohortAmount(c.investedTotal, tokenDecimals)}</td>
                  <td>{formatCohortAmount(c.recoveredTotal, tokenDecimals)}</td>
                  <td>{formatRecoveryTarget(c.roiProgressBps)}</td>
                  <td>{statusLabel[cohortStatus(c)]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>

      {detail ? (
        <section className="card-tight space-y-2" aria-label={t.cohorts.investors}>
          <h3 className="font-semibold">
            {t.cohorts.investors} · #{detail.cohort.cohortId}
          </h3>
          {cohortCaps(detail.cohort, tokenDecimals).length > 0 ? (
            <ul className="text-sm" aria-label={t.cohorts.capsTitle} data-testid="cohort-caps">
              {cohortCaps(detail.cohort, tokenDecimals).map((cap) => (
                <li key={cap.key}>
                  {t.cohorts.caps[cap.key]}: {cap.value}
                </li>
              ))}
            </ul>
          ) : null}
          {detail.investors.length === 0 ? <p className="text-sm">{t.cohorts.noInvestors}</p> : null}
          <ul className="text-sm">
            {detail.investors.map((i) => (
              <li key={i.investor}>
                {i.investor} — {i.weightExact ?? i.weight} ({i.tokens})
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <ModuleCallForm
        communityId={communityId}
        targetId="investmentCohortManager"
        target={modules?.investmentCohortManager}
        accessManager={modules?.accessManager}
        abi={ICM_ABI}
        functionName="createCohort"
        labels={createLabels}
        fields={[
          { name: "targetRoiBps", label: t.cohorts.targetRoi, kind: "number", defaultValue: "15000", help: t.cohorts.targetRoiHelp },
          { name: "priorityWeight", label: t.cohorts.priorityWeight, kind: "number", defaultValue: "1" },
          { name: "terms", label: t.cohorts.terms, kind: "text", help: t.cohorts.termsHelp },
          { name: "startAt", label: t.cohorts.startAt, kind: "number", defaultValue: "0" },
          { name: "endAt", label: t.cohorts.endAt, kind: "number", defaultValue: "0" },
          { name: "active", label: t.cohorts.active, kind: "bool", defaultValue: "true" },
        ]}
        buildArgs={(v) => [v.targetRoiBps, v.priorityWeight, toTermsHash(String(v.terms)), BigInt(v.startAt as number), BigInt(v.endAt as number), v.active]}
        summary={(v) => `${t.cohorts.summaryCreate} (${formatRecoveryTarget(Number(v.targetRoiBps))})`}
        onSuccess={() => void refetch()}
      />

      <ModuleCallForm
        communityId={communityId}
        targetId="investmentCohortManager"
        target={modules?.investmentCohortManager}
        accessManager={modules?.accessManager}
        abi={ICM_ABI}
        functionName="setCohortActive"
        labels={toggleLabels}
        fields={[
          { name: "cohortId", label: t.cohorts.cohortId, kind: "uint" },
          { name: "active", label: t.cohorts.nextActive, kind: "bool", defaultValue: "true" },
        ]}
        buildArgs={(v) => [v.cohortId, v.active]}
        summary={(v) => `${t.cohorts.summaryToggle} #${String(v.cohortId)} → ${String(v.active)}`}
        onSuccess={() => void refetch()}
      />
    </div>
  );
}
