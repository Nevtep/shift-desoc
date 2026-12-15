"use client";

import Link from "next/link";
import type { Route } from "next";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { encodeFunctionData, formatUnits, zeroAddress, type Abi } from "viem";
import { useChainId } from "wagmi";

import factoryArtifact from "../../abis/ProjectFactory.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { usePaymentToken } from "../../hooks/usePaymentToken";
import { useProjects } from "../../hooks/useProjects";
import { useWriteSurface } from "../../hooks/useWriteSurface";
import { getProjectsI18n } from "../../lib/i18n-projects";
import { describeWriteSurfaceReason } from "../../lib/i18n-write-surface";
import { scheduleIndexerRefresh } from "../../lib/indexer-refresh";
import {
  buildCreateArgs,
  nextStatuses,
  PROJECT_STATUSES,
  readLinks,
  type ProjectDto,
  type ProjectInputError,
  type ProjectStatus,
} from "../../lib/projects/projects";
import { ModuleCallForm } from "../admin/module-call-form";

const ABI = factoryArtifact.abi as Abi;

export function ProjectsPanel({ communityId }: { communityId: number }) {
  const t = getProjectsI18n();
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const factory = modules?.projectFactory as `0x${string}` | undefined;
  const { data } = useProjects(communityId);
  const queryClient = useQueryClient();
  const payment = usePaymentToken(modules?.communityToken);
  const statusWriter = useWriteSurface({ communityId, target: factory, accessManager: modules?.accessManager, abi: ABI, functionName: "setProjectStatus" });
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!factory) return <p>{t.notDeployed}</p>;

  const surface = statusWriter.surface;
  const statusReason =
    surface.kind !== "disabled"
      ? null
      : surface.reason === "wallet_disconnected"
        ? t.walletDisconnected
        : surface.reason === "checking"
          ? t.authorityChecking
          : describeWriteSurfaceReason(surface.reason, { roleId: surface.roleId, functionName: "setProjectStatus" });
  const unit = payment.decimals === null ? t.baseUnits : (payment.symbol ?? "");

  const refreshAfterConfirmation = () => scheduleIndexerRefresh(queryClient, [["projects", communityId]]);

  async function setStatus(project: ProjectDto, next: ProjectStatus) {
    const args = [BigInt(project.projectId), PROJECT_STATUSES.indexOf(next)] as const;
    setMessage(null);
    if (surface.kind === "proposal") {
      const calldata = encodeFunctionData({ abi: ABI, functionName: "setProjectStatus", args });
      setMessage(`${t.manualProposal} target=${factory} data=${calldata}`);
      return;
    }
    setBusy(true);
    try {
      await statusWriter.execute(args, { waitForReceipt: true });
      setMessage(t.submitted);
      refreshAfterConfirmation();
    } catch (error) {
      setMessage(`${t.failed}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  const formatGoal = (goal: string | null | undefined) => {
    if (!goal || !/^\d+$/.test(goal) || goal === "0") return t.noValue;
    return payment.decimals === null ? `${goal} ${t.baseUnits}` : `${formatUnits(BigInt(goal), payment.decimals)} ${payment.symbol ?? ""}`.trim();
  };

  return (
    <div className="space-y-6" data-testid="projects">
      <p className="text-sm">{t.subtitle}</p>
      {data ? (
        <p className="text-sm">
          {t.total}: {data.summary.total}
        </p>
      ) : null}
      {data && data.projects.length === 0 ? <p>{t.none}</p> : null}
      {statusReason ? <p className="text-xs text-muted-foreground">{statusReason}</p> : null}
      <ul className="space-y-2 text-sm">
        {data?.projects.map((p) => {
          const links = readLinks(p.links);
          return (
            <li key={p.id} className="card-tight space-y-1" data-testid={`project-${p.projectId}`}>
              <p className="break-all font-medium">
                #{p.projectId} · {p.cid}
              </p>
              <p>
                {t.status}: {t.statuses[(p.status ?? "unknown") as keyof typeof t.statuses] ?? t.statuses.unknown} · {t.goal}: {formatGoal(p.goal)} ·{" "}
                {p.cohortId && p.cohortId !== "0" ? (
                  <Link className="underline" href={`/communities/${communityId}/economy/cohorts` as Route}>
                    {t.cohort} #{p.cohortId}
                  </Link>
                ) : (
                  `${t.cohort}: ${t.noValue}`
                )}
              </p>
              <p className="break-all text-xs text-muted-foreground">
                {t.creator}: {p.creator}
                {p.token1155 !== zeroAddress ? ` · ${t.token}: ${p.token1155}` : ""}
              </p>
              {links.length > 0 ? (
                <ul className="text-xs">
                  {links.map((link) => (
                    <li key={link} className="break-all">
                      {/^https?:\/\//i.test(link) ? (
                        <a className="underline" href={link} target="_blank" rel="noopener noreferrer">
                          {link}
                        </a>
                      ) : (
                        link
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
              {nextStatuses(p.status).length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {nextStatuses(p.status).map((next) => (
                    <button key={next} type="button" className="btn-ghost text-sm" disabled={surface.kind === "disabled" || busy} onClick={() => setStatus(p, next)}>
                      {t.transitions[next]}
                    </button>
                  ))}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {message ? (
        <p role="status" className="break-all text-sm">
          {message}
        </p>
      ) : null}

      <ModuleCallForm
        // Remounts once the token decimals arrive so the goal label matches the unit that is parsed.
        key={unit}
        communityId={communityId}
        target={factory}
        accessManager={modules?.accessManager}
        abi={ABI}
        functionName="create"
        fields={[
          { name: "cid", label: t.cid, kind: "text" },
          { name: "token1155", label: t.token, kind: "text" },
          { name: "cohortId", label: t.cohortField, kind: "text" },
          { name: "goal", label: unit ? `${t.goal} (${unit})` : t.goal, kind: "text" },
          { name: "links", label: t.links, kind: "text" },
          { name: "active", label: t.activeField, kind: "bool", defaultValue: "false" },
        ]}
        buildArgs={(v) => {
          try {
            return buildCreateArgs(v as Parameters<typeof buildCreateArgs>[0], payment.decimals);
          } catch (error) {
            throw new Error(t.errors[(error as Error).message as ProjectInputError] ?? (error as Error).message);
          }
        }}
        summary={(v) => `${t.createTitle}: ${String(v.cid)}`}
        labels={{
          title: t.createTitle,
          submitDirect: t.create,
          submitGovernance: t.proposeCreate,
          authorityVerified: t.authorityVerified,
          authorityGovernance: t.authorityGovernance,
          authorityChecking: t.authorityChecking,
          walletDisconnected: t.walletDisconnected,
          moduleMissing: t.notDeployed,
          success: t.submitted,
          draftSaved: t.draftSaved,
          draftFailed: t.draftFailed,
          governanceLink: t.governanceLink,
          manualProposal: t.manualProposal,
        }}
        waitForReceipt
        onSuccess={refreshAfterConfirmation}
      />
    </div>
  );
}
