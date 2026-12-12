"use client";

import Link from "next/link";
import { useState } from "react";
import { type Address, keccak256, stringToHex } from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";

import type { ValuableActionDto } from "../../lib/graphql/queries";
import {
  useValuableActionAuthorityMode,
  useValuableActionDirectWriteAuthority,
} from "../../hooks/useValuableActionAuthorityMode";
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
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";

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
  const { address } = useAccount();
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { writeContractAsync, isPending: isWriting } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const [previewPayload, setPreviewPayload] = useState<ValuableActionFormValue | null>(null);
  const [createdActionId, setCreatedActionId] = useState<number | null>(null);
  const [createGovernanceCta, setCreateGovernanceCta] = useState(false);
  const [editGovernanceCta, setEditGovernanceCta] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activationStatusMessage, setActivationStatusMessage] = useState<string | null>(null);
  const [activationErrorMessage, setActivationErrorMessage] = useState<string | null>(null);
  const [isTogglingActivation, setIsTogglingActivation] = useState(false);
  const mutations = useValuableActionAdminMutations();
  const isCreateFlow = !action;

  const authorityCheckEnabled = boundaryValid && isConnected && communityId > 0;

  const adminAuthority = useValuableActionDirectWriteAuthority({
    operation: isCreateFlow ? "create" : "edit",
    walletAddress: address,
    registryAddress: modules?.valuableActionRegistry,
    accessManagerAddress: modules?.accessManager,
    publicClient,
    enabled: authorityCheckEnabled,
  });

  const activationAuthority = useValuableActionDirectWriteAuthority({
    operation: action?.isActive ? "deactivate" : "activate",
    walletAddress: address,
    registryAddress: modules?.valuableActionRegistry,
    accessManagerAddress: modules?.accessManager,
    publicClient,
    enabled: authorityCheckEnabled && !isCreateFlow,
  });

  const adminMode = useValuableActionAuthorityMode({
    operation: isCreateFlow ? "create" : "edit",
    boundaryValid,
    hasDirectWrite: adminAuthority.hasDirectWrite,
    hasGovernancePath: true,
    isConnected,
  });

  const activationMode = useValuableActionAuthorityMode({
    operation: action?.isActive ? "deactivate" : "activate",
    boundaryValid,
    hasDirectWrite: activationAuthority.hasDirectWrite,
    hasGovernancePath: true,
    isConnected,
  });

  const blockedReason = adminMode.mode === "blocked" ? adminMode.reasonMessage : null;
  const readinessBlocked = readinessStatus === "unavailable";
  const createBlockedByReadiness = readinessBlocked && !canCreate;
  const mutationBlocked = isCreateFlow ? createBlockedByReadiness : readinessBlocked;

  async function submitDirectRegistryWrite(args: {
    functionName: "proposeValuableAction" | "update";
    args: readonly unknown[];
  }) {
    if (!modules?.valuableActionRegistry) {
      throw new Error(t.registryMissing);
    }
    if (!publicClient) {
      throw new Error(t.publicClientUnavailable);
    }
    if (!address) {
      throw new Error(t.connectWallet);
    }

    await publicClient.simulateContract({
      address: modules.valuableActionRegistry,
      abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
      functionName: args.functionName,
      args: args.args,
      account: address as Address,
    });

    const txHash = await writeContractAsync({
      address: modules.valuableActionRegistry,
      abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
      functionName: args.functionName,
      args: args.args,
    });

    return publicClient.waitForTransactionReceipt({ hash: txHash });
  }

  async function handleCreateSubmit(basePayload: ValuableActionMutationPayload) {
    try {
      const result = await mutations.create.mutateAsync({ mode: adminMode.mode, payload: basePayload });

      if (adminMode.mode !== "direct_write") {
        const draftSaved = persistGovernanceDraft(buildValuableActionCreateDraftKey(communityId), basePayload);
        setCreateGovernanceCta(true);
        setStatusMessage(buildGovernanceFallbackMessage(adminAuthority.status, "create", draftSaved));
        return;
      }

      if (!result.contractPayload) {
        throw new Error(t.payloadFailed);
      }
      if (!publicClient || !modules?.valuableActionRegistry) {
        throw new Error(t.registryMissing);
      }

      const proposalRef = keccak256(
        stringToHex(
          `${communityId}:${(basePayload.title ?? "").trim()}:${(basePayload.metadataCid ?? "").trim()}:${Date.now()}`
        )
      );

      try {
        const receipt = await submitDirectRegistryWrite({
          functionName: "proposeValuableAction",
          args: [result.contractPayload, proposalRef],
        });

        const decodedActionId = extractCreatedActionIdFromReceipt(receipt);
        setCreatedActionId(decodedActionId);
        setStatusMessage(
          decodedActionId !== null ? t.proposedOnChain : t.proposedNoId
        );
      } catch (writeError) {
        if (isAccessManagedUnauthorized(writeError)) {
          const draftSaved = persistGovernanceDraft(buildValuableActionCreateDraftKey(communityId), basePayload);
          setCreateGovernanceCta(true);
          setStatusMessage(t.directWriteRejected(buildDraftPersistenceSuffix(draftSaved)));
          return;
        }
        throw writeError;
      }
    } catch (error) {
      setErrorMessage(extractWriteFailureMessage(error));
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
        setStatusMessage(buildGovernanceFallbackMessage(adminAuthority.status, "edit", draftSaved));
        return;
      }

      if (!result.contractPayload) {
        throw new Error(t.payloadFailed);
      }

      try {
        await submitDirectRegistryWrite({
          functionName: "update",
          args: [BigInt(actionId), result.contractPayload],
        });
        setStatusMessage(t.updatedOnChain(actionId));
      } catch (writeError) {
        if (isAccessManagedUnauthorized(writeError)) {
          const draftSaved = persistGovernanceDraft(buildValuableActionEditDraftKey(communityId, actionId), editPayload);
          setEditGovernanceCta(true);
          setStatusMessage(t.directUpdateRejected(buildDraftPersistenceSuffix(draftSaved)));
          return;
        }
        throw writeError;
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
        throw new Error(t.registryMissing);
      }
      if (!publicClient) {
        throw new Error(t.publicClientUnavailable);
      }
      if (!address) {
        throw new Error(t.connectWallet);
      }

      if (action?.isActive) {
        await publicClient.simulateContract({
          address: modules.valuableActionRegistry,
          abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
          functionName: "deactivate",
          args: [BigInt(actionId)],
          account: address as Address,
        });
        const txHash = await writeContractAsync({
          address: modules.valuableActionRegistry,
          abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
          functionName: "deactivate",
          args: [BigInt(actionId)],
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        setActivationStatusMessage(t.deactivatedOnChain(actionId));
      } else {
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

        await publicClient.simulateContract({
          address: modules.valuableActionRegistry,
          abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
          functionName: "activateFromGovernance",
          args: [BigInt(actionId), proposalRef],
          account: address as Address,
        });
        const txHash = await writeContractAsync({
          address: modules.valuableActionRegistry,
          abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
          functionName: "activateFromGovernance",
          args: [BigInt(actionId), proposalRef],
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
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
    }
  }

  return (
    <section className="card space-y-3 p-4" aria-label="valuable-action-admin-panel">
      <h3 className="text-lg font-semibold">{isCreateFlow ? t.createTitle : t.adminTitle}</h3>
      {blockedReason ? <p className="text-sm text-red-600">{blockedReason}</p> : null}
      {mutationBlocked ? (
        <p className="text-sm text-amber-600">{t.projectionUnavailable}</p>
      ) : null}
      {adminAuthority.isChecking ? (
        <p className="text-xs text-muted-foreground">{t.verifyingAuthority}</p>
      ) : null}
      {adminMode.mode === "direct_write" ? (
        <p className="text-xs text-emerald-600">
          {t.directVerified}
        </p>
      ) : null}
      {adminMode.mode === "governance_required" ? (
        <p className="text-xs text-muted-foreground">
          {t.governanceRequired}
        </p>
      ) : null}
      {isCreateFlow ? (
        <p className="text-xs text-muted-foreground">
          {t.flow}
        </p>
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
          setCreateGovernanceCta(false);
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
            communityTokenReward: payload.communityTokenReward,
            jurorsMin: payload.jurorsMin,
            panelSize: payload.panelSize,
            verifyWindow: payload.verifyWindow,
            cooldownPeriod: payload.cooldownPeriod,
            revocable: payload.revocable,
            proposalThreshold: payload.proposalThreshold,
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
      {isCreateFlow && createGovernanceCta ? (
        <Link
          className="btn-outline"
          href={buildValuableActionProposalHref({ communityId, operation: "create" })}
        >
          {t.openProposalBuilder}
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
        <p className="text-xs text-muted-foreground">{t.submittingActivation}</p>
      ) : null}
      {activationStatusMessage ? <p className="text-xs text-emerald-600">{activationStatusMessage}</p> : null}
      {activationErrorMessage ? <p className="text-xs text-destructive">{activationErrorMessage}</p> : null}
      {isWriting ? (
        <p className="text-xs text-muted-foreground">{t.submittingTx}</p>
      ) : null}
    </section>
  );
}
