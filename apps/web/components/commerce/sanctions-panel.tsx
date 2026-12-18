"use client";

import { stringToHex, type Abi } from "viem";
import { useChainId } from "wagmi";

import positionSanctionsArtifact from "../../abis/PositionSanctions.json" assert { type: "json" };
import sbtPermissionsArtifact from "../../abis/SBTPermissions.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useSanctions, useSbtRequirements } from "../../hooks/useStore";
import { parseSelectors } from "../../lib/commerce/store";
import { getStoreI18n } from "../../lib/i18n-commerce-store";
import { ModuleCallForm } from "../admin/module-call-form";
import { storeFormLabels } from "./store-form-labels";

const SANCTIONS_ABI = positionSanctionsArtifact.abi as Abi;
const SBT_ABI = sbtPermissionsArtifact.abi as Abi;

/** Position sanctions and SBT requirements: the two AccessManager-gated modules that decide who may act. */
export function SanctionsPanel({ communityId }: { communityId: number }) {
  const t = getStoreI18n();
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const sanctions = useSanctions(communityId);
  const requirements = useSbtRequirements(communityId);
  const accessManager = modules?.accessManager as string | undefined;
  const sanctionsAddress = modules?.positionSanctions as string | undefined;
  const sbtAddress = modules?.sbtPermissions as string | undefined;

  return (
    <div className="space-y-8" data-testid="sanctions-panel">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t.sanctionsTitle}</h2>
        <p className="text-sm">{t.sanctionsBody}</p>
        <ModuleCallForm
          communityId={communityId}
          targetId="positionSanctions"
          target={sanctionsAddress}
          accessManager={accessManager}
          abi={SANCTIONS_ABI}
          functionName="sanction"
          callerTokenField="tokenId"
          labels={storeFormLabels(t.sanction)}
          fields={[
            { name: "positionTokenId", label: t.positionTokenId, kind: "uint" },
            { name: "reason", label: t.reason, kind: "text" },
            { name: "tokenId", label: "SBT token ID", kind: "uint", defaultValue: "0" },
          ]}
          buildArgs={(v) => [v.positionTokenId, stringToHex(String(v.reason ?? "")), v.tokenId]}
          summary={(v) => `${t.sanction}: #${String(v.positionTokenId)}`}
          onSuccess={() => void sanctions.refetch()}
        />
        <ModuleCallForm
          communityId={communityId}
          targetId="positionSanctions"
          target={sanctionsAddress}
          accessManager={accessManager}
          abi={SANCTIONS_ABI}
          functionName="lift"
          labels={storeFormLabels(t.liftSanction)}
          fields={[{ name: "positionTokenId", label: t.positionTokenId, kind: "uint" }]}
          buildArgs={(v) => [v.positionTokenId]}
          summary={(v) => `${t.liftSanction}: #${String(v.positionTokenId)}`}
          onSuccess={() => void sanctions.refetch()}
        />
        {sanctions.data && sanctions.data.sanctions.length === 0 ? <p className="text-sm">{t.noSanctions}</p> : null}
        <ul className="space-y-1 text-sm">
          {sanctions.data?.sanctions.map((s) => (
            <li key={s.id}>
              #{s.positionTokenId} · {s.suspended ? t.suspended : t.lifted}
              {s.reason ? ` · ${s.reason}` : ""}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t.requirementsTitle}</h2>
        <p className="text-sm">{t.requirementsBody}</p>
        <ModuleCallForm
          communityId={communityId}
          targetId="sbtPermissions"
          target={sbtAddress}
          accessManager={accessManager}
          abi={SBT_ABI}
          functionName="setRequirements"
          labels={storeFormLabels(t.setRequirements)}
          fields={[
            { name: "target", label: t.target, kind: "address" },
            { name: "selectors", label: t.selectors, kind: "text" },
            { name: "kind", label: t.requirementKind, kind: "number", defaultValue: "0" },
            { name: "id", label: t.requirementId, kind: "bytes32" },
          ]}
          buildArgs={(v) => [v.target, parseSelectors(String(v.selectors ?? "")), v.kind, v.id]}
          summary={(v) => `${t.setRequirements}: ${String(v.target)}`}
          onSuccess={() => void requirements.refetch()}
        />
        {requirements.data && requirements.data.requirements.length === 0 ? <p className="text-sm">{t.noRequirements}</p> : null}
        <ul className="space-y-1 text-sm">
          {requirements.data?.requirements.map((r) => (
            <li key={r.id} className="break-all">
              {r.target} · {r.selector} · kind {r.kind} · {r.requirementId}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
