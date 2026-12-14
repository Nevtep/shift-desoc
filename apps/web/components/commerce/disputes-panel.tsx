"use client";

import { useCallback, useState } from "react";
import type { Abi } from "viem";
import { useAccount, useChainId, useWriteContract } from "wagmi";

import disputesArtifact from "../../abis/CommerceDisputes.json" assert { type: "json" };
import { useCommerceDisputes } from "../../hooks/useCommerceDisputes";
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { disputeActions, type DisputeAction } from "../../lib/commerce/disputes";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { getDisputesI18n } from "../../lib/i18n-commerce-disputes";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";

const ABI = disputesArtifact.abi as Abi;

export function DisputesPanel({ communityId }: { communityId: number }) {
  const t = getDisputesI18n();
  const c = getEconomyI18n().common;
  const chainId = useChainId();
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const target = modules?.commerceDisputes as `0x${string}` | undefined;
  const { data, refetch } = useCommerceDisputes(communityId);
  const [message, setMessage] = useState<string | null>(null);

  const run = useCallback(
    async (fn: () => Promise<unknown>) => {
      setMessage(null);
      try {
        await fn();
        setMessage(t.submitted);
        void refetch();
      } catch {
        setMessage(t.failed);
      }
    },
    [t, refetch],
  );

  if (!target) return <p>{t.notDeployed}</p>;
  const me = address?.toLowerCase();
  const now = Math.floor(Date.now() / 1000);

  const labelsFor = (title: string): ModuleCallFormLabels => ({
    title,
    submitDirect: t.submit,
    submitGovernance: t.submitGov,
    authorityVerified: c.authorityVerified,
    authorityGovernance: c.authorityGovernance,
    authorityChecking: c.authorityChecking,
    walletDisconnected: c.walletDisconnected,
    moduleMissing: c.moduleMissing,
    success: c.success,
    draftSaved: c.draftSaved,
    draftFailed: c.draftFailed,
    governanceLink: c.governanceLink,
  });
  const common = { communityId, targetId: "commerceDisputes" as const, target, accessManager: modules?.accessManager, abi: ABI, onSuccess: () => void refetch() };

  const act = (disputeId: string, action: DisputeAction, outcome?: 1 | 2) => {
    const id = BigInt(disputeId);
    if (action === "castVote") return run(() => writeContractAsync({ address: target, abi: ABI, functionName: "castVote", args: [id, outcome ?? 1] }));
    return run(() => writeContractAsync({ address: target, abi: ABI, functionName: action, args: [id] }));
  };

  return (
    <div className="space-y-6" data-testid="commerce-disputes">
      <p className="text-sm">{t.separation}</p>
      {data ? (
        <section className="card-tight text-sm">
          <h2 className="text-lg font-semibold">{t.summary}</h2>
          <p>
            {t.open}: {data.summary.open} · {t.resolved}: {data.summary.resolved} · {t.cancelled}: {data.summary.cancelled} · {t.refunded}: {data.summary.refunded} · {t.paid}: {data.summary.paid}{data.summary.awaitingRuling !== undefined ? ` · ${t.awaitingRuling}: ${data.summary.awaitingRuling}` : ""}{data.summary.policy !== undefined ? ` · ${t.policy}: ${data.summary.policy}` : ""}
          </p>
        </section>
      ) : null}
      {data && data.disputes.length === 0 ? <p>{t.none}</p> : null}
      {data?.disputes.map((dsp) => {
        const jurors = dsp.jurors ? dsp.jurors.split(",") : [];
        const actions = disputeActions({ status: dsp.status, hasJurors: jurors.length > 0, isJuror: Boolean(me && jurors.includes(me)), juryDeadline: dsp.juryDeadline ? Number(dsp.juryDeadline) : null, now });
        return (
          <article key={dsp.id} className="card-tight space-y-1 text-sm" data-testid={`dispute-${dsp.disputeId}`}>
            <p>
              #{dsp.disputeId} · {t.types[dsp.disputeType]} #{dsp.relatedId} · {t.status[dsp.status]} · {t.outcome[dsp.outcome]} · {dsp.amount}
            </p>
            <p>
              {t.votes}: {dsp.refundVotes} / {dsp.payoutVotes} · {t.jurors}: {jurors.length}
            </p>
            {actions.map((a) =>
              a === "castVote" ? (
                <span key={a}>
                  <button type="button" onClick={() => act(dsp.disputeId, a, 1)}>
                    {t.voteRefund}
                  </button>
                  <button type="button" onClick={() => act(dsp.disputeId, a, 2)}>
                    {t.votePay}
                  </button>
                </span>
              ) : (
                <button key={a} type="button" onClick={() => act(dsp.disputeId, a)}>
                  {t[a]}
                </button>
              ),
            )}
          </article>
        );
      })}

      <ModuleCallForm {...common} functionName="finalizeDispute" labels={labelsFor(t.finalize)}
        fields={[{ name: "disputeId", label: t.disputeId, kind: "uint" }, { name: "outcome", label: t.outcomeField, kind: "uint" }]}
        buildArgs={(v) => {
          if (v.outcome !== 1n && v.outcome !== 2n) throw new Error("outcome must be 1 or 2");
          return [v.disputeId, v.outcome];
        }}
        summary={(v) => `${t.finalize}: #${String(v.disputeId)} → ${String(v.outcome)}`} />
      <ModuleCallForm {...common} functionName="cancelDispute" labels={labelsFor(t.cancel)}
        fields={[{ name: "disputeId", label: t.disputeId, kind: "uint" }]}
        buildArgs={(v) => [v.disputeId]} summary={(v) => `${t.cancel}: #${String(v.disputeId)}`} />
      {message ? <p role="status">{message}</p> : null}
    </div>
  );
}
