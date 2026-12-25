"use client";

import Link from "next/link";
import { useState } from "react";
import type { Abi } from "viem";
import { useChainId, usePublicClient } from "wagmi";

import type { ValuableActionDto } from "../../lib/graphql/queries";
import { useValuableActionAuthorityMode } from "../../hooks/useValuableActionAuthorityMode";
import { useWriteSurface, type WritePhase } from "../../hooks/useWriteSurface";
import {
  useValuableActionAdminMutations,
  type ValuableActionMutationPayload,
} from "../../hooks/useValuableActionAdminMutations";
import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "../../hooks/useCommunityModules";
import {
  buildDraftPersistenceSuffix,
  buildGovernanceFallbackMessage,
} from "../../lib/valuable-actions/authority-messages";
import { extractCreatedActionIdFromReceipt } from "../../lib/valuable-actions/created-action-id";
import { persistGovernanceDraft } from "../../lib/valuable-actions/draft-persistence";
import {
  buildValuableActionCreateDraftKey,
  buildValuableActionEditDraftKey,
  buildValuableActionProposalHref,
} from "../../lib/valuable-actions/governance";
import { ValuableActionActivationControls } from "./valuable-action-activation-controls";
import { ValuableActionForm, type ValuableActionFormValue } from "./valuable-action-form";
import { ValuableActionSubmitPreview } from "./valuable-action-submit-preview";
import { describeProposeFailure } from "../../lib/valuable-actions/propose-failure";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { describeWriteSurface, getWriteSurfaceI18n } from "../../lib/i18n-write-surface";
import { moduleMissingText } from "../../lib/community-module-read";

function extractWriteFailureMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  if (typeof error === "object" && error !== null && "shortMessage" in error) {
    const shortMessage = (error as { shortMessage?: unknown }).shortMessage;
    if (typeof shortMessage === "string" && shortMessage.trim().length > 0) {
      return shortMessage;
    }
  }

  return getEngagementsUiI18n().valuableActions.admin.writeFailed;
}

function isAccessManagedUnauthorized(error: unknown): boolean {
  const asAny = error as {
    message?: string;
    shortMessage?: string;
    cause?: {
      data?: {
        errorName?: string;
      };
      message?: string;
    };
  };

  if (asAny?.cause?.data?.errorName === "AccessManagedUnauthorized") {
    return true;
  }

  const combined = `${asAny?.message ?? ""} ${asAny?.shortMessage ?? ""} ${asAny?.cause?.message ?? ""}`.toLowerCase();
  return combined.includes("accessmanagedunauthorized") || combined.includes("unauthorized");
}

type Props = {
  communityId: number;
  action: ValuableActionDto | null;
  boundaryValid: boolean;
  isConnected: boolean;
  canCreate: boolean;
  readinessStatus?: "healthy" | "lagging" | "unavailable";
};

export function ValuableActionAdminPanel({
  communityId,
  action,
  boundaryValid,
  isConnected,
  canCreate,
  readinessStatus = "healthy",
}: Props) {
  const t = getEngagementsUiI18n().valuableActions.admin;
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesRead;
  const [previewPayload, setPreviewPayload] = useState<ValuableActionFormValue | null>(null);
  const [createdActionId, setCreatedActionId] = useState<number | null>(null);
  const [editGovernanceCta, setEditGovernanceCta] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activationStatusMessage, setActivationStatusMessage] = useState<string | null>(null);
  const [activationErrorMessage, setActivationErrorMessage] = useState<string | null>(null);
  const [isTogglingActivation, setIsTogglingActivation] = useState(false);
  const [isWriting, setIsWriting] = useState(false);
  const [writePhase, setWritePhase] = useState<WritePhase | null>(null);
  const ws = getWriteSurfaceI18n();
  const phaseText = { simulating: ws.simulating, awaiting_signature: ws.awaitingSignature, confirming: ws.confirming };
  const phaseOptions = { onPhase: (phase: WritePhase) => setWritePhase(phase) };
  const mutations = useValuableActionAdminMutations();
  const isCreateFlow = !action;

  const authorityCheckEnabled = boundaryValid && isConnected && communityId > 0;
  const registryAbi = COMMUNITY_MODULE_ABIS.valuableActionRegistry as Abi;
  const registryWriter = { communityId, targetId: "valuableActionRegistry" as const, abi: registryAbi };

  // Creating is not `restricted` on-chain: any member proposes with their own wallet (the contract checks membership).
  const createWriter = useWriteSurface({
    ...registryWriter,
    functionName: "proposeValuableAction",
    unrestricted: true,
    enabled: authorityCheckEnabled && isCreateFlow,
  });
  const editWriter = useWriteSurface({
    ...registryWriter,
    functionName: "update",
    enabled: authorityCheckEnabled && !isCreateFlow,
  });
  const activationWriter = useWriteSurface({
    ...registryWriter,
    functionName: action?.isActive ? "deactivate" : "activateFromGovernance",
    enabled: authorityCheckEnabled && !isCreateFlow,
  });

  const adminWriter = isCreateFlow ? createWriter : editWriter;
  const adminMode = useValuableActionAuthorityMode({
    operation: isCreateFlow ? "create" : "edit",
    boundaryValid,
    hasDirectWrite: adminWriter.surface.kind === "direct",
    hasGovernancePath: adminWriter.surface.kind === "proposal",
    isConnected,
  });

  const activationMode = useValuableActionAuthorityMode({
    operation: action?.isActive ? "deactivate" : "activate",
    boundaryValid,
    hasDirectWrite: activationWriter.surface.kind === "direct",
    hasGovernancePath: activationWriter.surface.kind === "proposal",
    isConnected,
  });

  // Disabled by the contracts (not by the boundary/wallet checks): say why, with the real reason.
  const blockedReason =
    adminMode.mode !== "blocked"
      ? null
      : adminMode.reasonCode === "no_authority_path"
        ? describeWriteSurface(adminWriter.surface, { functionName: adminWriter.functionName })
        : adminMode.reasonMessage;
  const readinessBlocked = readinessStatus === "unavailable";
  const createBlockedByReadiness = readinessBlocked && !canCreate;
  const mutationBlocked = isCreateFlow ? createBlockedByReadiness : readinessBlocked;

  async function handleCreateSubmit(basePayload: ValuableActionMutationPayload) {
    try {
      const result = await mutations.create.mutateAsync({ mode: "direct_write", payload: basePayload });

      if (!result.contractPayload) {
        throw new Error(t.payloadFailed);
      }
      if (!modules?.valuableActionRegistry) {
        throw new Error(moduleMissingText(modulesRead, t.registryMissing));
      }

      setIsWriting(true);
      const { receipt } = await createWriter.execute([result.contractPayload], phaseOptions);

      const decodedActionId = extractCreatedActionIdFromReceipt(receipt as Parameters<typeof extractCreatedActionIdFromReceipt>[0]);
      setCreatedActionId(decodedActionId);
      setStatusMessage(decodedActionId !== null ? t.proposedOnChain : t.proposedNoId);
    } catch (error) {
      setErrorMessage(describeProposeFailure(error, t, extractWriteFailureMessage));
    } finally {
      setIsWriting(false);
      setWritePhase(null);
    }
  }

  async function handleEditSubmit(basePayload: ValuableActionMutationPayload) {
    const actionId = action?.actionId;
    if (typeof actionId !== "number") {
      setErrorMessage(t.selectBeforeEdit);
      return;
    }

    const editPayload = { ...basePayload, actionId };

    try {
      const result = await mutations.edit.mutateAsync({ mode: adminMode.mode, payload: editPayload });

      if (adminMode.mode !== "direct_write") {
        const draftSaved = persistGovernanceDraft(buildValuableActionEditDraftKey(communityId, actionId), editPayload);
        setEditGovernanceCta(true);
        setStatusMessage(buildGovernanceFallbackMessage("unauthorized", "edit", draftSaved));
        return;
      }

      if (!result.contractPayload) {
        throw new Error(t.payloadFailed);
      }

      try {
        setIsWriting(true);
        await editWriter.execute([BigInt(actionId), result.contractPayload], phaseOptions);
        setStatusMessage(t.updatedOnChain(actionId));
      } catch (writeError) {
        if (isAccessManagedUnauthorized(writeError)) {
          const draftSaved = persistGovernanceDraft(buildValuableActionEditDraftKey(communityId, actionId), editPayload);
          setEditGovernanceCta(true);
          setStatusMessage(t.directUpdateRejected(buildDraftPersistenceSuffix(draftSaved)));
          return;
        }
        throw writeError;
      } finally {
        setIsWriting(false);
        setWritePhase(null);
      }
    } catch (error) {
      setErrorMessage(extractWriteFailureMessage(error));
    }
  }

  async function handleActivationToggle() {
    const actionId = action?.actionId;
    if (readinessBlocked || typeof actionId !== "number") return;
    if (activationMode.mode !== "direct_write") return;

    setActivationStatusMessage(null);
    setActivationErrorMessage(null);
    setIsTogglingActivation(true);

    try {
      if (!modules?.valuableActionRegistry) {
        throw new Error(moduleMissingText(modulesRead, t.registryMissing));
      }

      if (action?.isActive) {
        await activationWriter.execute([BigInt(actionId)], phaseOptions);
        setActivationStatusMessage(t.deactivatedOnChain(actionId));
      } else {
        if (!publicClient) {
          throw new Error(t.publicClientUnavailable);
        }
        const proposalRef = await publicClient.readContract({
          address: modules.valuableActionRegistry,
          abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
          functionName: "pendingValuableActions",
          args: [BigInt(actionId)],
        });

        if (
          !proposalRef ||
          proposalRef === "0x0000000000000000000000000000000000000000000000000000000000000000"
        ) {
          setActivationErrorMessage(t.noPendingRef(actionId));
          return;
        }

        await activationWriter.execute([BigInt(actionId), proposalRef], phaseOptions);
        setActivationStatusMessage(t.activatedOnChain(actionId));
      }
    } catch (error) {
      if (isAccessManagedUnauthorized(error)) {
        setActivationErrorMessage(t.activationRejected);
      } else {
        setActivationErrorMessage(extractWriteFailureMessage(error));
      }
    } finally {
      setIsTogglingActivation(false);
      setWritePhase(null);
    }
  }

  return (
    <section id="propose-valuable-action" className="card space-y-3 p-4" aria-label="valuable-action-admin-panel">
      <h3 className="text-lg font-semibold">{isCreateFlow ? t.createTitle : t.adminTitle}</h3>
      {blockedReason ? <p className="text-sm text-red-600">{blockedReason}</p> : null}
      {mutationBlocked ? (
        <p className="text-sm text-amber-600">{t.projectionUnavailable}</p>
      ) : null}
      {adminWriter.isChecking ? (
        <p className="text-xs text-muted-foreground">{t.verifyingAuthority}</p>
      ) : null}
      {!isCreateFlow && adminMode.mode === "direct_write" ? (
        <p className="text-xs text-emerald-600">
          {t.directVerified}
        </p>
      ) : null}
      {!isCreateFlow && adminMode.mode === "governance_required" ? (
        <p className="text-xs text-muted-foreground">
          {t.governanceRequired}
        </p>
      ) : null}
      {isCreateFlow ? (
        <>
          <p className="text-xs text-muted-foreground">{t.memberFlow}</p>
          <p className="text-xs text-muted-foreground">{t.flow}</p>
        </>
      ) : null}

      <ValuableActionForm
        initialValue={{
          title: action?.title ?? "",
          metadataCid: action?.evidenceSpecCid ?? "",
          ruleSummary: "",
        }}
        onSubmit={async (payload) => {
          if (mutationBlocked) return;
          if (adminMode.mode === "blocked") return;
          setPreviewPayload(payload);
          setCreatedActionId(null);
          setEditGovernanceCta(false);
          setErrorMessage(null);
          setStatusMessage(null);

          const basePayload = {
            communityId,
            title: payload.title,
            metadataCid: payload.metadataCid,
            ruleSummary: payload.ruleSummary,
            category: payload.category,
            verifierPolicy: payload.verifierPolicy,
            membershipTokenReward: payload.membershipTokenReward,
            jurorsMin: payload.jurorsMin,
            panelSize: payload.panelSize,
            verifyWindow: payload.verifyWindow,
            cooldownPeriod: payload.cooldownPeriod,
            titleTemplate: payload.title,
          };

          if (isCreateFlow) {
            await handleCreateSubmit(basePayload);
            return;
          }

          await handleEditSubmit(basePayload);
        }}
      />

      {previewPayload ? <ValuableActionSubmitPreview payload={previewPayload} /> : null}

      {statusMessage ? <p className="text-xs text-emerald-600">{statusMessage}</p> : null}
      {errorMessage ? <p className="text-xs text-destructive">{errorMessage}</p> : null}
      {isCreateFlow && createdActionId ? (
        <Link
          className="btn-primary"
          href={buildValuableActionProposalHref({
            communityId,
            operation: "activate",
            actionId: createdActionId,
            nextActive: true,
          })}
        >
          {t.createActivationProposal}
        </Link>
      ) : null}
      {!isCreateFlow && editGovernanceCta && typeof action?.actionId === "number" ? (
        <Link
          className="btn-outline"
          href={buildValuableActionProposalHref({
            communityId,
            operation: "edit",
            actionId: action.actionId,
          })}
        >
          {t.openProposalBuilder}
        </Link>
      ) : null}

      <ValuableActionActivationControls
        communityId={communityId}
        actionId={action?.actionId}
        isActive={Boolean(action?.isActive)}
        mode={readinessBlocked ? "blocked" : activationMode.mode}
        onToggle={() => {
          void handleActivationToggle();
        }}
      />

      {isTogglingActivation ? (
        <p className="text-xs text-muted-foreground" role="status">{writePhase ? phaseText[writePhase] : t.submittingActivation}</p>
      ) : null}
      {activationStatusMessage ? <p className="text-xs text-emerald-600">{activationStatusMessage}</p> : null}
      {activationErrorMessage ? <p className="text-xs text-destructive">{activationErrorMessage}</p> : null}
      {isWriting ? (
        <p className="text-xs text-muted-foreground" role="status">{writePhase ? phaseText[writePhase] : t.submittingTx}</p>
      ) : null}
    </section>
  );
}
