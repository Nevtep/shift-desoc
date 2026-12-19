"use client";

import type { Abi } from "viem";
import { useChainId, useReadContract } from "wagmi";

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
  const sbt = modules?.valuableActionSBT;
  // The contract says who is registered, so a bad add-on can be removed while the indexer is down
  const registered = useReadContract({ address: sbt, abi: SBT_ABI, functionName: "addons", query: { enabled: Boolean(sbt) } });
  const history = useAddons(communityId);
  const active = (registered.data as readonly string[] | undefined)?.map((a) => a.toLowerCase());
  if (!modules) return <p>{t.loading}</p>;
  if (!sbt) return null;

  const form = (functionName: "addAddon" | "removeAddon", title: string) => ({
    communityId,
    targetId: "valuableActionSBT" as const,
    target: sbt,
    accessManager: modules.accessManager,
    abi: SBT_ABI,
    functionName,
    waitForReceipt: true,
    buildArgs: (v: Record<string, unknown>) => [v.addon],
    summary: (v: Record<string, unknown>) => `${title}: ${String(v.addon)}`,
    labels: { ...settings, moduleMissing: t.readError, title } satisfies ModuleCallFormLabels,
    onSuccess: () => {
      void registered.refetch();
      void history.refetch();
    },
  });

  return (
    <section className="space-y-3" data-testid="settings-addons">
      <h2 className="text-lg font-semibold">{t.title}</h2>
      <p className="text-sm text-muted-foreground">{t.subtitle}</p>
      {registered.isLoading ? <p>{t.loading}</p> : null}
      {registered.isError ? <p role="alert">{t.readError}</p> : null}
      {history.isError ? <p role="alert">{t.historyError}</p> : null}
      {active?.length === 0 ? <p>{t.empty}</p> : null}
      <ul className="space-y-2">
        {active?.map((address) => {
          const record = history.data?.items.find((a) => a.addon === address);
          return (
            <li key={address} className="card-tight text-sm" data-testid={`addon-${address}`}>
              <p className="break-all font-mono">{address}</p>
              {record ? (
                <p>
                  {t.failedCalls}: {record.failedCalls}
                  {record.lastFailedTokenId !== null ? ` · ${t.lastFailure} #${record.lastFailedTokenId}` : ""}
                  {record.lastFailedAt !== null ? ` (${new Date(record.lastFailedAt).toLocaleString()})` : ""}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      <ModuleCallForm {...form("addAddon", t.add)} fields={[{ name: "addon", label: t.address, kind: "address" }]} />
      {active?.length ? (
        <ModuleCallForm
          {...form("removeAddon", t.remove)}
          key={active.join()}
          fields={[{ name: "addon", label: t.address, kind: "address", defaultValue: active[0], options: active.map((a) => ({ value: a, label: a })) }]}
        />
      ) : null}
    </section>
  );
}
