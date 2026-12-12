"use client";

import { useAccount, useChainId, usePublicClient } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useModuleCallAuthority } from "../../hooks/useModuleCallAuthority";
import { PARAM_CONTROLLER_ABI, useParamGroups } from "../../hooks/useParamGroups";
import { getParamsI18n } from "../../lib/i18n-params";
import { PARAM_GROUPS, buildSetterArgs } from "../../lib/params/groups";
import { ModuleCallForm } from "../admin/module-call-form";

export function ParamsPanel({ communityId }: { communityId: number }) {
  const t = getParamsI18n();
  const fieldLabels = t.fields as Record<string, string>;
  const chainId = useChainId();
  const account = useAccount();
  const publicClient = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const paramController = modules?.paramController;
  const { values, isLoading, isError } = useParamGroups(paramController, communityId);

  const authority = useModuleCallAuthority({
    walletAddress: account.address,
    target: paramController,
    accessManager: modules?.accessManager,
    abi: PARAM_CONTROLLER_ABI,
    functionName: "setGovernanceParams",
    publicClient: publicClient as never,
    enabled: account.status === "connected" && Boolean(paramController),
  });

  if (modules && !paramController) return <p role="alert">{t.moduleMissing}</p>;

  const mode =
    account.status !== "connected"
      ? t.walletDisconnected
      : authority.isChecking || authority.status === "unknown"
        ? t.modeChecking
        : authority.status === "verified"
          ? t.modeAdmin
          : authority.status === "unavailable"
            ? t.modeUnresolved
            : t.modeGovernance;

  const labels = {
    title: "",
    submitDirect: t.submitDirect,
    submitGovernance: t.submitGovernance,
    authorityVerified: t.authorityVerified,
    authorityGovernance: t.authorityGovernance,
    authorityChecking: t.authorityChecking,
    walletDisconnected: t.walletDisconnected,
    moduleMissing: t.moduleMissing,
    success: t.success,
    draftSaved: t.draftSaved,
    draftFailed: t.draftFailed,
    governanceLink: t.governanceLink,
  };

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t.subtitle}</p>
      <p role="status" data-testid="authority-mode" className="card-tight text-sm">
        {mode}
      </p>
      {isLoading ? <p>{t.loading}</p> : null}
      {isError ? <p role="alert">{t.readError}</p> : null}
      {values
        ? PARAM_GROUPS.map((group) => {
            const current = values[group.id] ?? {};
            const groupLabel = (t.groups as Record<string, string>)[group.id];
            return (
              <section key={group.id} className="space-y-3" data-testid={`param-group-${group.id}`}>
                <h2 className="text-lg font-semibold">{groupLabel}</h2>
                <ModuleCallForm
                  key={`${group.id}:${JSON.stringify(current)}`}
                  communityId={communityId}
                  targetId="paramController"
                  target={paramController}
                  accessManager={modules?.accessManager}
                  abi={PARAM_CONTROLLER_ABI}
                  functionName={group.setter}
                  fields={group.fields.map((field) => ({
                    ...field,
                    label: fieldLabels[field.name] ?? field.name,
                    defaultValue: current[field.name],
                    help: `${t.current}: ${current[field.name]}`,
                  }))}
                  buildArgs={(v) => buildSetterArgs(group, communityId, v)}
                  summary={() => `${t.summary}: ${groupLabel}`}
                  labels={{ ...labels, title: groupLabel }}
                />
              </section>
            );
          })
        : null}
    </div>
  );
}
