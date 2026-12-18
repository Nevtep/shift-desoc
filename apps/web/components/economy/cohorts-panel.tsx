"use client";

import Link from "next/link";
import type { Route } from "next";
import type { Abi } from "viem";
import { useChainId } from "wagmi";

import investmentCohortManagerArtifact from "../../abis/InvestmentCohortManager.json" assert { type: "json" };
import { useCohorts } from "../../hooks/useCohorts";
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useInvestmentTokenDecimals } from "../../hooks/useInvestments";
import { useProjects } from "../../hooks/useProjects";
import { offerProjectOptions } from "../../lib/commerce/currencies";
import { buildRoundTerms, formatCohortAmount, formatPercent, type RoundForm, type RoundInputError } from "../../lib/economy/cohorts";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";

const ICM_ABI = investmentCohortManagerArtifact.abi as Abi;

/** Investment rounds (SHI-333): the list, and the admin form that opens a round. */
export function CohortsPanel({ communityId }: { communityId: number }) {
  const { common, cohorts: t } = getEconomyI18n();
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { cohorts, config, isLoading, isError, refetch } = useCohorts(communityId);
  const decimals = useInvestmentTokenDecimals(communityId);
  const projects = useProjects(communityId);
  const amount = (raw: string) => formatCohortAmount(raw, decimals);

  const labels: ModuleCallFormLabels = {
    title: t.createTitle,
    submitDirect: t.submitCreate,
    submitGovernance: t.submitCreateGov,
    authorityVerified: common.authorityVerified,
    authorityGovernance: common.authorityGovernance,
    authorityChecking: common.authorityChecking,
    walletDisconnected: common.walletDisconnected,
    moduleMissing: common.moduleMissing,
    success: common.success,
    draftSaved: common.draftSaved,
    draftFailed: common.draftFailed,
    governanceLink: common.governanceLink,
  };
  const field = (name: keyof typeof t.fields, kind: "text" | "uint" = "text", extra: Record<string, unknown> = {}) => ({ name, label: t.fields[name], kind, ...extra });

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t.subtitle}</p>
      <section className="card-tight overflow-x-auto">
        {isLoading ? <p>{common.loading}</p> : null}
        {isError ? (
          <p role="alert">
            {common.indexerError}{" "}
            <button className="underline" onClick={() => void refetch()}>
              ↻
            </button>
          </p>
        ) : null}
        {!isLoading && !isError && cohorts.length === 0 ? <p>{common.empty}</p> : null}
        {cohorts.length > 0 ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left">
                <th>{t.colId}</th>
                <th>{t.colProject}</th>
                <th>{t.colShare}</th>
                <th>{t.colRecovery}</th>
                <th>{t.colRaised}</th>
                <th>{t.colStatus}</th>
              </tr>
            </thead>
            <tbody>
              {cohorts.map((c) => (
                <tr key={c.id} data-testid={`cohort-row-${c.cohortId}`}>
                  <td>
                    <Link className="underline" href={`/communities/${communityId}/economy/cohorts/${c.cohortId}` as Route}>
                      #{c.cohortId}
                    </Link>
                  </td>
                  <td>{c.projectId === "0" ? t.wholeCommunity : `${t.project} #${c.projectId}`}</td>
                  <td>{formatPercent(c.shareBps)}</td>
                  <td>{formatPercent(c.targetRoiBps)}</td>
                  <td>
                    {amount(c.raised)} / {amount(c.targetAmount)}
                  </td>
                  <td>{t.statuses[c.status] ?? c.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>

      <section className="space-y-2 text-sm">
        <p role="note">{t.arbitratorWarning}</p>
        {config && !config.arbitrator ? <p role="alert">{t.noArbitrator}</p> : null}
        {config?.arbitrator ? (
          <p className="break-all text-xs text-muted-foreground">
            {t.arbitrator}: {config.arbitrator}
          </p>
        ) : null}
      </section>

      <ModuleCallForm
        communityId={communityId}
        targetId="investmentCohortManager"
        target={modules?.investmentCohortManager}
        accessManager={modules?.accessManager}
        abi={ICM_ABI}
        functionName="createRound"
        labels={labels}
        fields={[
          field("projectId", "uint", { defaultValue: "0", options: offerProjectOptions(projects.data?.projects ?? [], t.wholeCommunity) }),
          field("sharePercent", "text", { help: t.shareHelp }),
          field("recoveryPercent", "text", { defaultValue: "150" }),
          field("targetAmount"),
          field("minAmount", "text", { defaultValue: "0" }),
          field("deadline"),
          field("objectionWindowDays", "text", { defaultValue: "7" }),
          field("document"),
          field("tranchePercents", "text", { defaultValue: "100" }),
          field("dueDates"),
          field("milestones"),
        ]}
        buildArgs={(v) => {
          try {
            const form = Object.fromEntries(Object.entries(v).map(([k, value]) => [k, String(value ?? "")])) as RoundForm;
            return [buildRoundTerms(form, decimals)];
          } catch (error) {
            throw new Error(t.errors[(error as Error).message as RoundInputError] ?? (error as Error).message);
          }
        }}
        summary={(v) => `${t.summaryCreate}: ${String(v.sharePercent)}% · ${String(v.targetAmount)}`}
        onSuccess={() => void refetch()}
      />
    </div>
  );
}
