"use client";

import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Abi } from "viem";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import disputesArtifact from "../../abis/CommerceDisputes.json" assert { type: "json" };
import { useWriteContract } from "../../hooks/useWriteContract";
import { useCommerceDisputes } from "../../hooks/useCommerceDisputes";
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { canSubmitEvidence } from "../../lib/commerce/disputes";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { getDisputesI18n } from "../../lib/i18n-commerce-disputes";
import { scheduleIndexerRefresh } from "../../lib/indexer-refresh";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";
import { DisputeEvidence } from "./dispute-evidence";
import { Input } from "../ui/input";
import { moduleReadFallback } from "../ui/module-read-notice";

const ABI = disputesArtifact.abi as Abi;

export function DisputesPanel({ communityId }: { communityId: number }) {
  const t = getDisputesI18n();
  const c = getEconomyI18n().common;
  const chainId = useChainId();
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const publicClient = usePublicClient();
  const queryClient = useQueryClient();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesRead;
  const target = modules?.commerceDisputes as `0x${string}` | undefined;
  const { data, refetch } = useCommerceDisputes(communityId);
  const [message, setMessage] = useState<string | null>(null);
  const [evidence, setEvidence] = useState<Record<string, string>>({});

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

  const fallback = moduleReadFallback(modulesRead, target, <p>{t.notDeployed}</p>);
  if (fallback || !target) return <>{fallback}</>;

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

  const submitEvidence = (disputeId: string) =>
    run(async () => {
      const hash = await writeContractAsync({ address: target, abi: ABI, functionName: "submitEvidence", args: [BigInt(disputeId), evidence[disputeId] ?? ""] });
      const receipt = await publicClient?.waitForTransactionReceipt({ hash });
      if (receipt?.status === "reverted") throw new Error("reverted");
      scheduleIndexerRefresh(queryClient, [["dispute-evidence", communityId, disputeId], ["commerce-disputes", communityId]]);
    });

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
        const canEvidence = canSubmitEvidence({ status: dsp.status, buyer: dsp.buyer, seller: dsp.seller, account: address });
        return (
          <article key={dsp.id} className="card-tight space-y-1 text-sm" data-testid={`dispute-${dsp.disputeId}`}>
            <p>
              #{dsp.disputeId} · {t.types[dsp.disputeType]} #{dsp.relatedId} · {t.status[dsp.status]} · {t.outcome[dsp.outcome]} · {dsp.amount}
            </p>
            {dsp.status === "awaiting_ruling" ? <p>{t.awaitingNote}</p> : null}
            <DisputeEvidence communityId={communityId} disputeId={dsp.disputeId} />
            {canEvidence ? (
              <div className="space-y-1">
                <Input aria-label={t.evidenceURI} placeholder={t.evidenceURI} value={evidence[dsp.disputeId] ?? ""} onChange={(e) => setEvidence({ ...evidence, [dsp.disputeId]: e.target.value })} />
                <button type="button" onClick={() => submitEvidence(dsp.disputeId)}>
                  {t.submitEvidence}
                </button>
              </div>
            ) : null}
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
