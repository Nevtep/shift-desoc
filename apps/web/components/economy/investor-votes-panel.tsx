"use client";

import { useId, useState } from "react";
import type { Abi } from "viem";
import { useAccount } from "wagmi";

import investorApprovalArtifact from "../../abis/InvestorApproval.json" assert { type: "json" };
import { useCohorts } from "../../hooks/useCohorts";
import { useInvestments, useInvestmentTokenDecimals } from "../../hooks/useInvestments";
import { useInvestorApprovalAddress, useInvestorApprovals } from "../../hooks/useInvestorApprovals";
import { useMarketplaceCurrencies } from "../../hooks/useStore";
import { currencyState } from "../../lib/commerce/currencies";
import { APPROVAL_KIND, votableCohorts } from "../../lib/economy/approvals";
import { formatCohortAmount } from "../../lib/economy/cohorts";
import { totalsByCohort } from "../../lib/economy/investments";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { DirectActionButton } from "../admin/direct-action-button";
import { Input } from "../ui/input";
import { Select } from "../ui/select";

const APPROVAL_ABI = investorApprovalArtifact.abi as Abi;
const moment = (seconds: string | null) => (seconds === null ? "—" : new Date(Number(seconds) * 1000).toISOString().slice(0, 16).replace("T", " "));

/**
 * Investor votes (SHI-333 S21, SHI-331 S8): while they are owed money, investors approve one exact replacement of
 * the revenue router or the round manager, and object to a proposed currency. Each vote counts the investor's money
 * in one owed round.
 */
export function InvestorVotesPanel({ communityId }: { communityId: number }) {
  const { investments: t } = getEconomyI18n();
  const uid = useId();
  const { address } = useAccount();
  const [kind, setKind] = useState<number>(APPROVAL_KIND.router);
  const [target, setTarget] = useState("");
  const approval = useInvestorApprovalAddress(communityId);
  const { cohorts } = useCohorts(communityId);
  const { items } = useInvestments(communityId, address);
  const decimals = useInvestmentTokenDecimals(communityId);
  const approvals = useInvestorApprovals(communityId, kind, target);
  const currencies = useMarketplaceCurrencies(communityId);

  const owed = cohorts.filter((c) => BigInt(c.owedTotal) > 0n);
  const mine = address ? votableCohorts(owed, totalsByCohort(items, address)) : [];
  const now = Math.floor(Date.now() / 1000);
  const pending = (currencies.data?.currencies ?? []).filter((c) => c.objectionKey && currencyState(c, now) === "objection-open");
  const refresh = () => {
    void approvals.refetch();
    void currencies.refetch();
  };

  return (
    <section className="card-tight space-y-4 text-sm" aria-label={t.votesTitle}>
      <h2 className="text-lg font-semibold">{t.votesTitle}</h2>
      <p>{t.votesIntro}</p>
      {!approval ? <p role="alert">{t.unavailable}</p> : null}
      {address && mine.length === 0 ? <p>{t.notInvestor}</p> : null}

      <div className="space-y-2">
        <h3 className="font-semibold">{t.approvalsTitle}</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1" htmlFor={`${uid}-kind`}>
            <span className="font-medium">{t.kind}</span>
            <Select id={`${uid}-kind`} value={String(kind)} onChange={(e) => setKind(Number(e.target.value))}>
              <option value={String(APPROVAL_KIND.router)}>{t.kindRouter}</option>
              <option value={String(APPROVAL_KIND.cohortManager)}>{t.kindManager}</option>
            </Select>
          </label>
          <label className="space-y-1" htmlFor={`${uid}-target`}>
            <span className="font-medium">{t.targetAddress}</span>
            <Input id={`${uid}-target`} value={target} placeholder="0x…" onChange={(e) => setTarget(e.target.value.trim())} />
          </label>
        </div>
        {approvals.data ? (
          <>
            <p role="status">{approvals.data.approved ? t.approvedAll : t.notApproved}</p>
            {approvals.data.items.length === 0 ? <p>{t.noOwed}</p> : null}
            <ul className="space-y-1">
              {approvals.data.items.map((item) => (
                <li key={item.cohortId} data-testid={`approval-${item.cohortId}`}>
                  #{item.cohortId}: {t.colApproved} {formatCohortAmount(item.weight, decimals)} / {formatCohortAmount(item.raised, decimals)} ({item.approvers}) · {t.colMajority}:{" "}
                  {item.majority ? t.yes : t.no}
                </li>
              ))}
            </ul>
            {approval
              ? mine.map((cohortId) => (
                  <DirectActionButton
                    key={cohortId}
                    communityId={communityId}
                    target={approval}
                    abi={APPROVAL_ABI}
                    functionName="approve"
                    args={[BigInt(cohortId), kind, approvals.data!.target]}
                    label={`${t.approve} #${cohortId}`}
                    onDone={refresh}
                  />
                ))
              : null}
          </>
        ) : null}
      </div>

      <div className="space-y-2">
        <h3 className="font-semibold">{t.currencyTitle}</h3>
        {pending.length === 0 ? <p>{t.noPending}</p> : null}
        {pending.map((c) => (
          <div key={c.id} className="space-y-1" data-testid={`currency-objection-${c.currency}`}>
            <p className="break-all">
              {c.currency} · {t.objectUntil} {moment(c.objectionEndsAt)}
            </p>
            {approval
              ? mine.map((cohortId) => (
                  <DirectActionButton
                    key={cohortId}
                    communityId={communityId}
                    target={approval}
                    abi={APPROVAL_ABI}
                    functionName="object"
                    args={[BigInt(cohortId), c.objectionKey]}
                    label={`${t.objectWith} #${cohortId}`}
                    onDone={refresh}
                  />
                ))
              : null}
          </div>
        ))}
      </div>
    </section>
  );
}
