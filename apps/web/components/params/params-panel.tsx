"use client";

import { useChainId } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { PARAM_CONTROLLER_ABI, useParamGroups } from "../../hooks/useParamGroups";
import { useWriteSurface } from "../../hooks/useWriteSurface";
import { describeWriteSurface } from "../../lib/i18n-write-surface";
import { getParamsI18n } from "../../lib/i18n-params";
import { PARAM_GROUPS, buildSetterArgs } from "../../lib/params/groups";
import { ModuleCallForm } from "../admin/module-call-form";

/**
 * The banner is the decision applied to every group setter (and to the community through the registry
 * timelock gate), never to one setter standing in for the rest (F-05, R-02).
 */
function useGroupSurfaces(communityId: number, paramController: string | undefined) {
  // PARAM_GROUPS is a module constant, so this loop calls the same hooks in the same order on every render.
  return PARAM_GROUPS.map((group) =>
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useWriteSurface({
      communityId,
      targetId: "paramController",
      target: paramController,
      abi: PARAM_CONTROLLER_ABI,
      functionName: group.setter,
      timelockGated: true,
    })
  );
}

export function ParamsPanel({ communityId }: { communityId: number }) {
  const t = getParamsI18n();
  const fieldLabels = t.fields as Record<string, string>;
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const paramController = modules?.paramController;
  const { values, isLoading, isError } = useParamGroups(paramController, communityId);
  const writers = useGroupSurfaces(communityId, paramController);

  if (modules && !paramController) return <p role="alert">{t.moduleMissing}</p>;

  const groupLabels = t.groups as Record<string, string>;
  const lines = PARAM_GROUPS.map((group, index) => ({
    id: group.id,
    label: groupLabels[group.id],
    text: describeWriteSurface(writers[index].surface, { functionName: group.setter }),
    kind: writers[index].surface.kind,
  }));
  const uniform = lines.every((line) => line.text === lines[0].text);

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
      <div role="status" data-testid="authority-mode" className="card-tight text-sm">
        {uniform ? (
          <p>{lines[0].text}</p>
        ) : (
          <ul className="space-y-1">
            {lines.map((line) => (
              <li key={line.id} data-testid={`authority-mode-${line.id}`}>
                {line.label}: {line.text}
              </li>
            ))}
          </ul>
        )}
      </div>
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
                  timelockGated
                  abi={PARAM_CONTROLLER_ABI}
                  functionName={group.setter}
                  fields={group.fields.map((field) => ({
                    ...field,
                    label: fieldLabels[field.name] ?? field.name,
                    defaultValue: current[field.name],
                    help: `${t.current}: ${current[field.name]}`,
                  }))}
                  buildArgs={(v) => buildSetterArgs(group, communityId, v, current)}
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
