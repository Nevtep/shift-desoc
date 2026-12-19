"use client";

import type { Abi } from "viem";
import { useChainId } from "wagmi";

import valuableActionSBTArtifact from "../../abis/ValuableActionSBT.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useSbtAddOnFailures, useSbtAddOns } from "../../hooks/useSbtAddOns";
import { describeAddOnError, getSbtAddOnsI18n } from "../../lib/i18n-sbt-add-ons";
import { getSettingsI18n } from "../../lib/i18n-settings";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";

const SBT_ABI = valuableActionSBTArtifact.abi as Abi;

/**
 * Add-ons of the community's ValuableActionSBT: registration is governance-only (ADMIN), so the forms run direct for
 * the admin authority and turn into a governance proposal draft otherwise.
 */
export function SbtAddOnsPanel({ communityId }: { communityId: number }) {
  const t = getSbtAddOnsI18n();
  const c = getSettingsI18n();
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const addOns = useSbtAddOns(communityId);
  const failures = useSbtAddOnFailures(communityId);
  const sbt = modules?.valuableActionSBT as string | undefined;

  if (!sbt) return <p role="alert">{t.moduleMissing}</p>;

  const labels = (title: string): ModuleCallFormLabels => ({
    title,
    submitDirect: c.submitDirect,
    submitGovernance: c.submitGovernance,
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
  const common = {
    communityId,
    targetId: "valuableActionSBT" as const,
    target: sbt,
    accessManager: modules?.accessManager as string | undefined,
    abi: SBT_ABI,
    fields: [{ name: "addOn", label: t.addOnLabel, kind: "address" as const, help: t.addOnHelp }],
    buildArgs: (v: Record<string, unknown>) => [v.addOn],
    mapError: (message: string) => describeAddOnError(message),
    onSuccess: () => void addOns.refetch(),
  };

  return (
    <section className="card-tight space-y-4" data-testid="settings-sbt-add-ons">
      <h2 className="text-lg font-semibold">{t.title}</h2>
      <p className="text-sm text-muted-foreground">{t.body}</p>
      <ModuleCallForm {...common} functionName="addAddOn" summary={(v) => `${t.summaryAdd}: ${String(v.addOn)}`} labels={labels(t.addTitle)} />
      <ModuleCallForm {...common} functionName="removeAddOn" summary={(v) => `${t.summaryRemove}: ${String(v.addOn)}`} labels={labels(t.removeTitle)} />

      <div className="space-y-1">
        <h3 className="text-base font-semibold">{t.registered}</h3>
        {addOns.isError ? <p role="alert">{t.readError}</p> : null}
        {addOns.data && addOns.data.items.length === 0 ? <p className="text-sm">{t.noAddOns}</p> : null}
        <ul className="space-y-1 text-sm">
          {addOns.data?.items.map((row) => (
            <li key={row.id} data-testid={`add-on-${row.addOn}`} className="break-all">
              <span className="font-mono">{row.addOn}</span> · {row.active ? t.active : t.removed}
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-1">
        <h3 className="text-base font-semibold">{t.failures}</h3>
        <p className="text-xs text-muted-foreground">{t.failuresBody}</p>
        {failures.data && failures.data.items.length === 0 ? <p className="text-sm">{t.noFailures}</p> : null}
        <ul className="space-y-1 text-sm">
          {failures.data?.items.map((row) => (
            <li key={row.id} data-testid={`add-on-failure-${row.id}`} className="break-all">
              <span className="font-mono">{row.addOn}</span> · {t.token} #{row.tokenId} · {row.ended ? t.ended : t.issued}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
