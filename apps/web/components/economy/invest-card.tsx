"use client";

import { useId, useState } from "react";
import { formatUnits } from "viem";
import { useAccount } from "wagmi";

import { useCohorts } from "../../hooks/useCohorts";
import { useInvestCohort } from "../../hooks/useInvestments";
import { formatRecoveryTarget } from "../../lib/economy/cohorts";
import { planInvest } from "../../lib/economy/investments";
import { amountInputError, parseTokenAmount } from "../../lib/economy/token-member";
import { getInvestI18n } from "../../lib/i18n-invest";
import { getWriteSurfaceI18n } from "../../lib/i18n-write-surface";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select } from "../ui/select";

/**
 * Investor deposit (SHI-319 S5): fixed plain-language risk statement, one USDC approval, one invest call.
 * Investor-facing copy lives in `lib/i18n-invest.ts` and is covered by the forbidden-words test.
 */
export function InvestCard({ communityId }: { communityId: number }) {
  const t = getInvestI18n();
  const ws = getWriteSurfaceI18n();
  const uid = useId();
  const { address } = useAccount();
  const { cohorts } = useCohorts(communityId);
  const [picked, setPicked] = useState<number | null>(null);
  const [amountInput, setAmountInput] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const cohortId = picked ?? cohorts.find((c) => c.active && !c.completed)?.cohortId ?? cohorts[0]?.cohortId ?? null;
  const c = useInvestCohort(communityId, cohortId);
  const selected = cohorts.find((x) => x.cohortId === cohortId);

  const decimals = c.decimals;
  const amount = decimals === null ? null : parseTokenAmount(amountInput, decimals);
  const plan = planInvest({ amount, balance: c.balance, allowance: c.allowance, walletConnected: Boolean(address), paused: c.paused, cohort: c.cohort });
  const fmt = (v: bigint) => (decimals === null ? v.toString() : formatUnits(v, decimals));
  const reason = plan.blocked ? t.blocked[plan.blocked] : !acknowledged ? t.blocked.acknowledge : null;
  const busy = c.status.kind === "approving" || c.status.kind === "simulating" || c.status.kind === "awaiting_signature" || c.status.kind === "sending";
  const disabled = reason !== null || busy || amount === null;

  return (
    <section className="card-tight space-y-3 text-sm" aria-label={t.title} data-testid="invest-card">
      <h2 className="text-lg font-semibold">{t.title}</h2>
      <p>{t.intro}</p>

      <div data-testid="risk-statement" className="space-y-1 rounded-md border p-3" role="group" aria-label={t.statementTitle}>
        <h3 className="font-semibold">{t.statementTitle}</h3>
        <ul className="list-disc pl-5">
          {t.statement.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>

      {!c.moduleReady && cohorts.length > 0 ? <p role="alert">{t.moduleMissing}</p> : null}
      {cohorts.length === 0 ? <p>{t.noCohorts}</p> : null}
      {cohorts.length > 0 ? (
        <>
          <label className="block space-y-1">
            <span className="font-medium">{t.cohort}</span>
            <Select value={cohortId ?? ""} onChange={(e) => setPicked(Number(e.target.value))}>
              {cohorts.map((x) => (
                <option key={x.cohortId} value={x.cohortId}>
                  #{x.cohortId} · {t.recoveryTarget}: {formatRecoveryTarget(x.targetRoiBps)}
                </option>
              ))}
            </Select>
          </label>
          {selected ? (
            <p>
              {t.recoveryTarget}: {formatRecoveryTarget(selected.targetRoiBps)}
            </p>
          ) : null}
          {c.readError ? <p role="alert">{t.unavailable}</p> : null}
          {!c.ready && !c.readError ? <p role="status">{t.loading}</p> : null}
          {c.ready ? (
            <>
              <p>
                {t.balance}: {c.balance !== null ? fmt(c.balance) : "—"} · {t.allowance}: {c.allowance !== null ? fmt(c.allowance) : "—"}
              </p>
              <label className="block space-y-1">
                <span className="font-medium">{t.amount}</span>
                <Input value={amountInput} onChange={(e) => setAmountInput(e.target.value)} inputMode="decimal" aria-describedby={`${uid}-reason`} />
              </label>
              {decimals !== null && amountInputError(amountInput, decimals) === "decimals" ? <p role="alert">{t.tooManyDecimals(decimals)}</p> : null}
              {amount !== null ? (
                <p data-testid="weight-preview">
                  {t.weightPreview}: {fmt(plan.weight)}
                </p>
              ) : null}
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
                <span>{t.acknowledge}</span>
              </label>
              <p>{plan.needsApproval ? t.stepsApprove : t.stepsDirect}</p>
              <Button disabled={disabled} aria-describedby={`${uid}-reason`} onClick={() => amount !== null && void (plan.needsApproval ? c.approve(amount) : c.invest(amount))}>
                {plan.needsApproval ? t.approve : t.invest}
              </Button>
              {reason ? <p id={`${uid}-reason`}>{reason}</p> : null}
            </>
          ) : null}
        </>
      ) : null}

      {c.status.kind === "simulating" ? <p role="status">{ws.simulating}</p> : null}
      {c.status.kind === "sending" ? <p role="status">{t.submitted}</p> : null}
      {c.status.kind === "awaiting_signature" ? <p role="status">{ws.awaitingSignature}</p> : null}
      {c.status.kind === "error" ? <p role="alert">{c.status.rejected ? t.rejected : t.failed}</p> : null}
      {c.status.kind === "done" ? (
        <p role="status">
          {t.confirmed}{" "}
          {c.received !== null ? (
            <span data-testid="weight-received">
              {t.weightReceived}: {fmt(c.received)}
            </span>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
