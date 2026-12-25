"use client";

import { useEffect, useState } from "react";
import { usePublicClient } from "wagmi";

import { COMMUNITY_MODULE_ABIS } from "../../hooks/useCommunityModules";
import { evaluateSubmitEligibility, type SubmitEligibility } from "../../lib/engagements/submit-eligibility";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";

/**
 * Reads the participant's cooldown and active engagement count for the action and mirrors the contract's
 * checks, with the limit of the registry that Engagements itself uses (a replaced one may differ). Best effort: when a read fails nothing is claimed and the contract remains the authority.
 */
export function useSubmitEligibility(params: {
  engagements?: `0x${string}`;
  participant?: `0x${string}`;
  typeId: number;
  refreshKey?: unknown;
}): SubmitEligibility | null {
  const { engagements, participant, typeId, refreshKey } = params;
  const publicClient = usePublicClient();
  const [result, setResult] = useState<SubmitEligibility | null>(null);

  useEffect(() => {
    let cancelled = false;
    setResult(null);
    if (!publicClient || !engagements || !participant || !Number.isFinite(typeId) || typeId <= 0) return;
    (async () => {
      try {
        const id = BigInt(typeId);
        const registry = (await publicClient.readContract({ address: engagements, abi: COMMUNITY_MODULE_ABIS.engagements, functionName: "actionRegistry" } as any)) as `0x${string}`;
        const [nextAllowed, active, action, block] = await Promise.all([
          publicClient.readContract({ address: engagements, abi: COMMUNITY_MODULE_ABIS.engagements, functionName: "getParticipantCooldown", args: [participant, id] } as any),
          publicClient.readContract({ address: engagements, abi: COMMUNITY_MODULE_ABIS.engagements, functionName: "activeEngagementCounts", args: [participant, id] } as any),
          publicClient.readContract({ address: registry, abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry, functionName: "getValuableAction", args: [id] } as any),
          publicClient.getBlock()
        ]);
        if (cancelled) return;
        const maxConcurrent = BigInt((action as { maxConcurrent: bigint | number }).maxConcurrent);
        setResult(
          evaluateSubmitEligibility({
            nextAllowed: BigInt(nextAllowed as bigint),
            nowSec: BigInt(block.timestamp),
            active: BigInt(active as bigint),
            maxConcurrent
          })
        );
      } catch {
        if (!cancelled) setResult(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [engagements, participant, publicClient, refreshKey, typeId]);

  return result;
}

export function SubmitEligibilityNotice({ eligibility }: { eligibility: SubmitEligibility | null }) {
  if (!eligibility || eligibility.ok) return null;
  const t = getEngagementsUiI18n().submit;
  return (
    <span role="status" className="text-xs text-destructive">
      {eligibility.reason === "cooldown"
        ? t.cooldown(new Date(Number(eligibility.until) * 1000).toLocaleString())
        : t.maxActive(eligibility.active.toString(), eligibility.max.toString())}
    </span>
  );
}
