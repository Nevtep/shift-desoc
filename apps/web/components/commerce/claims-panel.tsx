"use client";

import type { Abi } from "viem";
import { useAccount, useChainId } from "wagmi";

import commerceDisputesArtifact from "../../abis/CommerceDisputes.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useOrderClaims } from "../../hooks/useStore";
import { claimEndLabel, type ClaimDto } from "../../lib/commerce/store";
import { getStoreI18n } from "../../lib/i18n-commerce-store";
import { ModuleCallForm } from "../admin/module-call-form";
import { storeFormLabels } from "./store-form-labels";

const ABI = commerceDisputesArtifact.abi as Abi;

type Role = "buyer" | "community";

function ClaimCard({ communityId, claim, role, target, accessManager, onDone }: { communityId: number; claim: ClaimDto; role: Role; target: string; accessManager?: string; onDone: () => void }) {
  const t = getStoreI18n();
  const orderId = BigInt(claim.orderId);
  const position = { name: "positionTokenId", label: t.positionTokenId, kind: "uint" as const };
  const common = { communityId, targetId: "commerceDisputes" as const, target, accessManager, abi: ABI, onSuccess: onDone };
  const ended = claimEndLabel(claim.closedHow);

  return (
    <article className="card-tight space-y-2 text-sm" data-testid={`claim-${claim.orderId}`}>
      <p>
        {t.order} #{claim.orderId} · {claim.amount} · {t.claimStatus[claim.status]}
        {ended ? ` · ${t.claimEnd[ended]}` : ""}
        {claim.closedRefund ? ` · ${claim.closedRefund}` : ""}
      </p>
      {claim.evidenceUri ? <p className="break-all">{claim.evidenceUri}</p> : null}
      {claim.offer ? (
        <p>
          {t.counterOffer}: {claim.offer}
        </p>
      ) : null}
      {claim.answerBy && claim.status !== "closed" ? (
        <p>
          {t.answerBy}: {new Date(Number(claim.answerBy) * 1000).toLocaleString()}
        </p>
      ) : null}

      {role === "community" && claim.status === "open" ? (
        <div className="space-y-2">
          <ModuleCallForm {...common} functionName="acceptClaim" callerTokenField="positionTokenId" labels={storeFormLabels(t.acceptClaim)} fields={[position]} buildArgs={(v) => [orderId, v.positionTokenId]} summary={() => `${t.acceptClaim}: #${claim.orderId}`} />
          <ModuleCallForm
            {...common}
            functionName="offerClaim" callerTokenField="positionTokenId"
            labels={storeFormLabels(t.counterOffer)}
            fields={[{ name: "offer", label: t.offerAmount, kind: "uint" }, position]}
            buildArgs={(v) => [orderId, v.offer, v.positionTokenId]}
            summary={() => `${t.counterOffer}: #${claim.orderId}`}
          />
          <ModuleCallForm
            {...common}
            functionName="sendClaimToJury" callerTokenField="positionTokenId"
            labels={storeFormLabels(t.sendToJury)}
            fields={[{ name: "evidenceURI", label: t.claimEvidence, kind: "text" }, position]}
            buildArgs={(v) => [orderId, String(v.evidenceURI ?? ""), v.positionTokenId]}
            summary={() => `${t.sendToJury}: #${claim.orderId}`}
          />
        </div>
      ) : null}

      {role === "buyer" && claim.status === "offered" ? (
        <div className="space-y-2">
          <ModuleCallForm {...common} unrestricted functionName="acceptClaimOffer" labels={storeFormLabels(t.acceptOffer)} fields={[]} buildArgs={() => [orderId]} summary={() => `${t.acceptOffer}: #${claim.orderId}`} />
          <ModuleCallForm
            {...common}
            unrestricted
            functionName="rejectClaimOffer"
            valueFrom="arbitrationCost"
            labels={storeFormLabels(t.rejectOffer)}
            fields={[{ name: "evidenceURI", label: t.claimEvidence, kind: "text" }]}
            buildArgs={(v) => [orderId, String(v.evidenceURI ?? "")]}
            summary={() => `${t.rejectOffer}: #${claim.orderId}`}
          />
        </div>
      ) : null}

      {claim.status === "open" || claim.status === "offered" ? (
        <ModuleCallForm {...common} unrestricted functionName="closeExpiredClaim" labels={storeFormLabels(t.closeExpired)} fields={[]} buildArgs={() => [orderId]} summary={() => `${t.closeExpired}: #${claim.orderId}`} />
      ) : null}
    </article>
  );
}

/** Claims of a community. `role="buyer"` lists the connected wallet's own claims; `role="community"` lists them all. */
export function ClaimsPanel({ communityId, role }: { communityId: number; role: Role }) {
  const t = getStoreI18n();
  const chainId = useChainId();
  const { address } = useAccount();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const claims = useOrderClaims(communityId, role === "buyer" ? { buyer: address ?? "0x0" } : {});
  const target = modules?.commerceDisputes as string | undefined;

  if (!target) return null;
  return (
    <section className="space-y-3" data-testid={`claims-${role}`}>
      <h2 className="text-lg font-semibold">{t.claims}</h2>
      {claims.isError ? <p>{t.indexerError}</p> : null}
      {claims.data && claims.data.claims.length === 0 ? <p>{t.noClaims}</p> : null}
      {claims.data?.claims.map((claim) => (
        <ClaimCard key={claim.id} communityId={communityId} claim={claim} role={role} target={target} accessManager={modules?.accessManager as string | undefined} onDone={() => void claims.refetch()} />
      ))}
    </section>
  );
}
