"use client";

import Link from "next/link";
import type { Route } from "next";
import { formatEther, type Abi } from "viem";
import { useAccount, useChainId, useReadContract } from "wagmi";

import investmentCohortManagerArtifact from "../../abis/InvestmentCohortManager.json" assert { type: "json" };
import { useCohortDetail } from "../../hooks/useCohorts";
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useInvestmentTokenDecimals } from "../../hooks/useInvestments";
import {
  canCloseRound,
  formatCohortAmount,
  formatPercent,
  milestoneActions,
  pendingMilestone,
  roundProgress,
  toContentHash,
  withdrawableAmount,
} from "../../lib/economy/cohorts";
import { getNativeSymbol } from "../../lib/chains/registry";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { DirectActionButton } from "../admin/direct-action-button";
import { ModuleCallForm } from "../admin/module-call-form";
import { InvestCard } from "./invest-card";

const ICM_ABI = investmentCohortManagerArtifact.abi as Abi;

const day = (seconds: string | null) => (seconds === null ? "—" : new Date(Number(seconds) * 1000).toISOString().slice(0, 10));
const moment = (seconds: string | null) => (seconds === null ? "—" : new Date(Number(seconds) * 1000).toISOString().slice(0, 16).replace("T", " "));

/** One investment round (SHI-333): terms, progress, investing, closing, withdrawals and the milestone path. */
export function RoundDetail({ communityId, cohortId }: { communityId: number; cohortId: number }) {
  const { common, cohorts: t } = getEconomyI18n();
  const chainId = useChainId();
  const { address } = useAccount();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { detail, isLoading, isError, refetch } = useCohortDetail(communityId, cohortId);
  // Each round finishes with the manager that created it, even after the community replaced its manager.
  const icm = (detail?.round?.manager ?? detail?.cohort.manager ?? undefined) as `0x${string}` | undefined;
  const decimals = useInvestmentTokenDecimals(communityId, icm);
  const cost = useReadContract({
    address: icm,
    abi: ICM_ABI,
    functionName: "arbitrationCost",
    args: [BigInt(cohortId)],
    query: { enabled: Boolean(icm && detail?.round?.arbitrator) },
  }).data as bigint | undefined;
  const arbitrationTimeout = useReadContract({ address: icm, abi: ICM_ABI, functionName: "ARBITRATION_TIMEOUT", query: { enabled: Boolean(icm) } }).data as bigint | undefined;

  if (isLoading) return <p>{common.loading}</p>;
  if (isError) return <p role="alert">{common.indexerError}</p>;
  if (!detail || !detail.round) return <p>{t.notFound}</p>;

  const { cohort, round, milestones, investors } = detail;
  const now = Math.floor(Date.now() / 1000);
  const amount = (raw: string | null) => formatCohortAmount(raw, decimals);
  const progress = roundProgress(cohort);
  const mine = address ? investors.find((i) => i.investor.toLowerCase() === address.toLowerCase()) : undefined;
  const withdrawable = mine ? withdrawableAmount(cohort, round, mine) : null;
  const pending = pendingMilestone(round, milestones);
  const actions = pending ? milestoneActions(pending, now, arbitrationTimeout === undefined ? null : Number(arbitrationTimeout)) : null;
  const refresh = () => void refetch();
  const action = { communityId, target: icm, abi: ICM_ABI, args: [BigInt(cohortId)], onDone: refresh };
  const formLabels = {
    title: t.submitTitle,
    submitDirect: t.submit,
    submitGovernance: t.submitGov,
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

  return (
    <div className="space-y-6">
      <Link className="text-sm underline" href={`/communities/${communityId}/economy/cohorts` as Route}>
        ← {t.back}
      </Link>

      <section className="card-tight space-y-1 text-sm" data-testid="round-terms" aria-label={t.terms}>
        <h2 className="text-lg font-semibold">
          {t.colId} #{cohort.cohortId} · {t.statuses[cohort.status] ?? cohort.status}
        </h2>
        <p>
          {t.colProject}: {cohort.projectId === "0" ? t.wholeCommunity : `${t.project} #${cohort.projectId}`}
        </p>
        <p>
          {t.share}: {formatPercent(cohort.shareBps)} · {t.collecting}: {formatPercent(cohort.collectingBps)} · {t.recovery}: {formatPercent(cohort.targetRoiBps)}
        </p>
        <p>
          {t.raised}: {amount(cohort.raised)} / {amount(cohort.targetAmount)} ({formatPercent(progress.raisedBps)}) · {t.minimum}: {amount(cohort.minAmount)} ·{" "}
          {progress.minReached ? t.minimumReached : t.minimumMissing}
        </p>
        <p>
          {t.deadline}: {day(round.deadline)} · {t.tranches}: {round.trancheBps.map(formatPercent).join(" + ")} · {t.investorsCount}: {cohort.investors}
        </p>
        <p>
          {t.released}: {amount(cohort.released)} · {t.recovered}: {amount(cohort.recovered)} · {t.owed}: {amount(cohort.owedTotal)}
        </p>
        <p className="break-all text-xs text-muted-foreground">
          {t.document}: {round.documentHash}
        </p>
        {round.refundOpen ? <p role="status">{t.refundOpen}</p> : null}
      </section>

      {cohort.status === "OPEN" ? (
        <InvestCard communityId={communityId} cohortId={cohortId} recoveryTargetBps={cohort.targetRoiBps} onInvested={refresh} />
      ) : null}

      {canCloseRound(cohort, round, now) ? (
        <section className="card-tight space-y-2 text-sm">
          <h3 className="font-semibold">{t.closeTitle}</h3>
          <p>{t.closeHelp}</p>
          <DirectActionButton {...action} functionName="closeRound" label={t.close} />
        </section>
      ) : null}

      {withdrawable !== null ? (
        <section className="card-tight space-y-2 text-sm" data-testid="withdraw">
          <h3 className="font-semibold">{t.withdrawTitle}</h3>
          <p>
            {t.withdrawAmount}: {amount(withdrawable.toString())}
          </p>
          <DirectActionButton {...action} functionName="withdraw" label={t.withdraw} />
        </section>
      ) : null}

      <section className="card-tight space-y-2 text-sm" aria-label={t.milestones}>
        <h3 className="font-semibold">{t.milestones}</h3>
        {milestones.length === 0 ? <p>{t.noMilestones}</p> : null}
        {milestones.length > 0 ? (
          <table className="w-full">
            <thead>
              <tr className="text-left">
                <th>{t.colTranche}</th>
                <th>{t.colDueDate}</th>
                <th>{t.colStatus}</th>
                <th>{t.colObjected}</th>
              </tr>
            </thead>
            <tbody>
              {milestones.map((m) => (
                <tr key={m.id} data-testid={`milestone-${m.tranche}`}>
                  <td>
                    #{m.tranche} ({formatPercent(round.trancheBps[m.tranche] ?? 0)})
                  </td>
                  <td>{day(m.dueDate)}</td>
                  <td>
                    {t.milestoneStatuses[m.status] ?? m.status}
                    {m.status === "SUBMITTED" ? ` · ${t.windowEnds} ${moment(m.windowEnd)}` : ""}
                  </td>
                  <td>
                    {amount(m.objectedWeight)} ({m.objectors})
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}

        {pending && actions ? (
          <div className="space-y-3" data-testid="pending-milestone">
            {actions.submit ? (
              <ModuleCallForm
                communityId={communityId}
                targetId="investmentCohortManager"
                target={icm}
                accessManager={modules?.accessManager}
                abi={ICM_ABI}
                functionName="submitMilestone"
                labels={formLabels}
                fields={[{ name: "evidence", label: t.evidence, kind: "text" }]}
                buildArgs={(v) => [BigInt(cohortId), toContentHash(String(v.evidence ?? ""))]}
                summary={() => `${t.summarySubmit} #${cohortId} · ${pending.tranche}`}
                onSuccess={refresh}
              />
            ) : null}
            {actions.object ? (
              <div className="space-y-1" data-testid="objection">
                <p>{t.objectHelp}</p>
                <p>
                  {t.yourWeight}: {amount(mine?.invested ?? "0")} · {t.majority} {amount((BigInt(cohort.raised) / 2n).toString())}
                </p>
                <DirectActionButton {...action} functionName="objectMilestone" label={t.object} disabled={!mine} />
              </div>
            ) : null}
            {actions.requestArbitration ? (
              <div className="space-y-1">
                <p>{t.arbitrationHelp}</p>
                <p>
                  {t.arbitrationCost}: {cost === undefined ? "—" : `${formatEther(cost)} ${getNativeSymbol(chainId)}`}
                </p>
                <DirectActionButton {...action} functionName="requestArbitration" value={cost} label={t.requestArbitration} disabled={cost === undefined} />
              </div>
            ) : null}
            {actions.finalize ? (
              <div className="space-y-1">
                <p>{t.finalizeHelp}</p>
                <DirectActionButton {...action} functionName="finalizeMilestone" label={t.finalize} />
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <section className="card-tight space-y-1 text-sm" aria-label={t.investors}>
        <h3 className="font-semibold">{t.investors}</h3>
        {investors.length === 0 ? <p>{t.noInvestors}</p> : null}
        <ul>
          {investors.map((i) => (
            <li key={i.id} className="break-all">
              {i.investor} — {amount(i.invested)}
              {i.withdrawn !== null ? ` (${t.withdrawn} ${amount(i.withdrawn)})` : ""}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
