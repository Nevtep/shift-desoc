"use client";

import type { Abi } from "viem";
import { useChainId } from "wagmi";

import sbtArtifact from "../../abis/ValuableActionSBT.json" assert { type: "json" };
import { useAddons } from "../../hooks/useAddons";
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { getAddonsI18n } from "../../lib/i18n-addons";
import { getSettingsI18n } from "../../lib/i18n-settings";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";

const SBT_ABI = sbtArtifact.abi as Abi;

/** Contracts told when the community's SBTs are issued or ended: the list, its failures, and add/remove. */
export function AddonsPanel({ communityId }: { communityId: number }) {
  const t = getAddonsI18n();
  const settings = getSettingsI18n();
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const addons = useAddons(communityId);
  const active = addons.data?.items.filter((a) => a.active) ?? [];
  const sbt = modules?.valuableActionSBT as string | undefined;
  if (modules && !sbt) return null;

  const form = (functionName: "addAddon" | "removeAddon", title: string) => ({
    communityId,
    targetId: "valuableActionSBT" as const,
    target: sbt,
    accessManager: modules?.accessManager as string | undefined,
    abi: SBT_ABI,
    functionName,
    waitForReceipt: true,
    buildArgs: (v: Record<string, unknown>) => [v.addon],
    summary: (v: Record<string, unknown>) => `${title}: ${String(v.addon)}`,
    labels: { ...settings, moduleMissing: t.readError, title } satisfies ModuleCallFormLabels,
    onSuccess: () => void addons.refetch(),
  });

  return (
    <section className="space-y-3" data-testid="settings-addons">
      <h2 className="text-lg font-semibold">{t.title}</h2>
      <p className="text-sm text-muted-foreground">{t.subtitle}</p>
      {addons.isLoading ? <p>{t.loading}</p> : null}
      {addons.isError ? <p role="alert">{t.readError}</p> : null}
      {addons.data && active.length === 0 ? <p>{t.empty}</p> : null}
      <ul className="space-y-2">
        {active.map((a) => (
          <li key={a.id} className="card-tight text-sm" data-testid={`addon-${a.addon}`}>
            <p className="break-all font-mono">{a.addon}</p>
            <p>
              {t.failedCalls}: {a.failedCalls}
              {a.lastFailedTokenId !== null ? ` · ${t.lastFailure} #${a.lastFailedTokenId}` : ""}
              {a.lastFailedAt !== null ? ` (${new Date(a.lastFailedAt).toLocaleString()})` : ""}
            </p>
          </li>
        ))}
      </ul>
      <ModuleCallForm {...form("addAddon", t.add)} fields={[{ name: "addon", label: t.address, kind: "address" }]} />
      {active.length > 0 ? (
        <ModuleCallForm
          {...form("removeAddon", t.remove)}
          key={active.map((a) => a.addon).join()}
          fields={[{ name: "addon", label: t.address, kind: "address", defaultValue: active[0]!.addon, options: active.map((a) => ({ value: a.addon, label: a.addon })) }]}
        />
      ) : null}
    </section>
  );
}
