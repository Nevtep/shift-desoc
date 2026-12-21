"use client";

import { useWriteContract } from "../../hooks/useWriteContract";
import { getDefaultChainId } from "../../lib/chains/registry";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { encodeFunctionData, toFunctionSignature, zeroAddress, type AbiFunction, type Address } from "viem";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import {
  ActionsTable,
  ExpertActionBuilder,
  GuidedActionBuilder,
  type PreparedAction
} from "../drafts/draft-create-form";
import { useProjectFactoryAuthority } from "../../hooks/useProjectFactoryAuthority";
import { WORK_OFFERS_KEY } from "../../lib/community-extension-modules";
import { useExtensionModule } from "../../hooks/useExtensionModule";
import { useInstalledTokens } from "../../hooks/useCommunityToken";
import { useTreasuryCustody } from "../../hooks/useTreasuryCustody";
import { useCommunityModules, COMMUNITY_MODULE_ABIS } from "../../hooks/useCommunityModules";
import {
  buildValuableActionContractPayload,
  type ValuableActionMutationPayload,
} from "../../hooks/useValuableActionAdminMutations";
import { buildValuableActionEditDraftKey } from "../../lib/valuable-actions/governance";
import { getAllowlistedSignatureSet } from "../../lib/actions/allowlist";
import { getClientLocale } from "../../lib/i18n";
import { getTreasurySpendI18n } from "../../lib/i18n-treasury-spend";
import { parseSpendDraft, spendDraftKey, validateSpendDraftTargets } from "../../lib/treasury/draft";
import { spendDraftToPreparedActions } from "../../lib/treasury/prepared-actions";
import { readGovernanceDraft } from "../../lib/valuable-actions/draft-persistence";
import { moduleCallDraftKey, parseCallDraft } from "../../lib/admin/module-call";
import {
  buildTargetAvailability,
  resolveTargetAddress
} from "../../lib/actions/target-resolution";
import { getTargetDefinition, listActionTargetIds, type ActionTargetId } from "../../lib/actions/registry";
import { buildModuleAddressMap, validateComposerAllowlist } from "../../lib/governance/direct-proposal-guards";
import { classifySubmitError, submitDirectProposal } from "../../lib/governance/direct-proposal-submit";
import { DirectProposalCreateComponent } from "./direct-proposal-create.component";
import { moduleMissingText } from "../../lib/community-module-read";

type ValuableActionTemplateContext = {
  operation: "create" | "edit" | "activate" | "deactivate";
  actionId?: number;
  nextActive?: boolean;
};

export function DirectProposalCreateContainer({
  communityId,
  valuableActionTemplate,
  moduleCallTemplate = false,
  treasurySpendTemplate = false,
}: {
  communityId: number;
  valuableActionTemplate?: ValuableActionTemplateContext;
  /** Prefill from the generic module-call draft saved by the Manager admin screens. */
  moduleCallTemplate?: boolean;
  /** Prefill the ordered treasury spend actions saved by the treasury spend builder (SHI-248). */
  treasurySpendTemplate?: boolean;
}) {
  const router = useRouter();
  const chainId = useChainId();
  const { status: accountStatus } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesRead;

  const [composerMode, setComposerMode] = useState<"guided" | "expert">("guided");
  const [proposalMode, setProposalMode] = useState<"binary" | "multi_choice">("binary");
  const [numOptions, setNumOptions] = useState(2);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [isUploadingMetadata, setIsUploadingMetadata] = useState(false);
  const [actions, setActions] = useState<PreparedAction[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const submitLock = useRef({ current: false });
  const valuableActionTemplateApplied = useRef(false);

  const expectedChainId = getDefaultChainId();
  const targetIds = useMemo(() => listActionTargetIds(), []);
  const treasurySafe = modules?.treasuryVault;
  const custody = useTreasuryCustody({ safe: treasurySafe, adapter: modules?.treasuryAdapter });
  const treasuryPolicyGuard = custody.data?.policyGuard && custody.data.policyGuard !== zeroAddress ? custody.data.policyGuard : null;
  const { address: workOffers } = useExtensionModule(communityId, WORK_OFFERS_KEY);
  const { data: tokens } = useInstalledTokens(modules?.valuableActionSBT);
  const communityToken = tokens?.length === 1 ? tokens[0] : undefined;
  const moduleAddressMap = useMemo(
    () => buildModuleAddressMap(modules, { treasuryPolicyGuard, workOffers, communityToken }),
    [modules, treasuryPolicyGuard, workOffers, communityToken]
  );

  const projectFactory = useProjectFactoryAuthority({
    factory: moduleAddressMap.projectFactory,
    governor: modules?.governor,
  });

  const targetAvailability = useMemo(() => {
    return projectFactory.gate(buildTargetAvailability(targetIds, chainId, moduleAddressMap, (targetId) =>
      [...getAllowlistedSignatureSet(targetId)]
    ));
  }, [targetIds, chainId, moduleAddressMap, projectFactory.gate]);

  const targetAvailabilityMap = useMemo(() => {
    return targetAvailability.reduce<Record<ActionTargetId, (typeof targetAvailability)[number]>>((acc, entry) => {
      acc[entry.targetId] = entry;
      return acc;
    }, {} as Record<ActionTargetId, (typeof targetAvailability)[number]>);
  }, [targetAvailability]);

  const allowlistedSignaturesByTarget = useMemo(() => {
    return targetIds.reduce<Record<string, Set<string>>>((acc, targetId) => {
      acc[targetId] = targetId === "projectFactory" ? projectFactory.signatures : getAllowlistedSignatureSet(targetId);
      return acc;
    }, {});
  }, [targetIds, projectFactory.signatures]);

  useEffect(() => {
    if (!valuableActionTemplate) return;
    if (valuableActionTemplateApplied.current) return;

    const targetAddress = resolveActionTarget("valuableActionRegistry");
    if (!targetAddress) return;

    if (valuableActionTemplate.operation === "deactivate") {
      if (!Number.isFinite(valuableActionTemplate.actionId) || (valuableActionTemplate.actionId as number) <= 0) {
        setErrorMessage("Valuable Action template requires a valid actionId for deactivation.");
        valuableActionTemplateApplied.current = true;
        return;
      }

      const actionId = BigInt(valuableActionTemplate.actionId as number);
      const calldata = encodeFunctionData({
        abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
        functionName: "deactivate",
        args: [actionId],
      });

      const preparedAction: PreparedAction = {
        targetId: "valuableActionRegistry",
        target: targetAddress,
        value: 0n,
        calldata,
        targetLabel: getTargetDefinition("valuableActionRegistry").label,
        functionSignature: "deactivate(uint256)",
        argsPreview: [`valuableActionId: ${actionId.toString()}`],
      };

      setActions((prev) => {
        if (prev.some((item) => item.functionSignature.startsWith("deactivate("))) return prev;
        return [...prev, preparedAction];
      });
      setSummary(`Deactivate Valuable Action #${actionId.toString()}`);
      setDescription("Template valuable_action preloaded for deactivation.");
      setStatusMessage("Valuable Action deactivation action preloaded.");
      valuableActionTemplateApplied.current = true;
      return;
    }

    if (valuableActionTemplate.operation === "activate") {
      if (!Number.isFinite(valuableActionTemplate.actionId) || (valuableActionTemplate.actionId as number) <= 0) {
        setErrorMessage("Valuable Action template requires a valid actionId for activation.");
        valuableActionTemplateApplied.current = true;
        return;
      }

      const actionId = BigInt(valuableActionTemplate.actionId as number);
      let cancelled = false;

      const run = async () => {
        if (!publicClient) {
          setErrorMessage("Public client unavailable for Valuable Action activation template.");
          valuableActionTemplateApplied.current = true;
          return;
        }

        try {
          const proposalRef = await publicClient.readContract({
            address: targetAddress,
            abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
            functionName: "pendingValuableActions",
            args: [actionId],
          });

          if (cancelled) return;

          if (!proposalRef || proposalRef === "0x0000000000000000000000000000000000000000000000000000000000000000") {
            setErrorMessage(
              `No pending proposalRef found for Valuable Action #${actionId.toString()}. Activate requires pending governance reference.`
            );
            valuableActionTemplateApplied.current = true;
            return;
          }

          const calldata = encodeFunctionData({
            abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
            functionName: "activateFromGovernance",
            args: [actionId, proposalRef],
          });

          const preparedAction: PreparedAction = {
            targetId: "valuableActionRegistry",
            target: targetAddress,
            value: 0n,
            calldata,
            targetLabel: getTargetDefinition("valuableActionRegistry").label,
            functionSignature: "activateFromGovernance(uint256,bytes32)",
            argsPreview: [
              `valuableActionId: ${actionId.toString()}`,
              `proposalRef: ${proposalRef}`,
            ],
          };

          setActions((prev) => {
            if (prev.some((item) => item.functionSignature.startsWith("activateFromGovernance("))) return prev;
            return [...prev, preparedAction];
          });
          setSummary(`Activate Valuable Action #${actionId.toString()}`);
          setDescription("Template valuable_action preloaded for activation.");
          setStatusMessage("Valuable Action activation action preloaded.");
        } catch {
          if (!cancelled) {
            setErrorMessage("Unable to preload Valuable Action activation payload.");
          }
        } finally {
          if (!cancelled) {
            valuableActionTemplateApplied.current = true;
          }
        }
      };

      void run();

      return () => {
        cancelled = true;
      };
    }

    if (valuableActionTemplate.operation === "edit") {
      const rawActionId = valuableActionTemplate.actionId as number;
      if (!Number.isSafeInteger(rawActionId) || rawActionId <= 0) {
        setErrorMessage("Valuable Action template requires a valid actionId for edit.");
        valuableActionTemplateApplied.current = true;
        return;
      }

      if (typeof window === "undefined") return;
      const actionId = BigInt(rawActionId);
      const editRaw = readGovernanceDraft(
        buildValuableActionEditDraftKey(communityId, valuableActionTemplate.actionId as number)
      );
      if (!editRaw) {
        setStatusMessage(
          "Valuable Action edit template selected. Complete the edit payload in the admin panel before routing here."
        );
        valuableActionTemplateApplied.current = true;
        return;
      }

      try {
        const payload = JSON.parse(editRaw) as ValuableActionMutationPayload;
        const contractPayload = buildValuableActionContractPayload(payload);

        const calldata = encodeFunctionData({
          abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
          functionName: "update",
          args: [actionId, contractPayload],
        });

        const preparedAction: PreparedAction = {
          targetId: "valuableActionRegistry",
          target: targetAddress,
          value: 0n,
          calldata,
          targetLabel: getTargetDefinition("valuableActionRegistry").label,
          functionSignature:
            "update(uint256,(uint32,uint8,bytes32,uint32,uint8,bytes32,uint32,uint32,uint32,uint32,uint32,address,string,string))",
          argsPreview: [
            `valuableActionId: ${actionId.toString()}`,
            `title: ${payload.title ?? ""}`,
            `category: ${payload.category ?? "ENGAGEMENT_ONE_SHOT"}`,
            `policy: ${payload.verifierPolicy ?? "JURY"}`,
            `jurorsMin: ${contractPayload.jurorsMin}`,
            `panelSize: ${contractPayload.panelSize}`,
            `verifyWindow: ${contractPayload.verifyWindow}`,
            `cooldownPeriod: ${contractPayload.cooldownPeriod}`,
            `evidenceSpecCID: ${contractPayload.evidenceSpecCID}`,
          ],
        };

        setActions((prev) => {
          if (prev.some((item) => item.functionSignature.startsWith("update("))) return prev;
          return [...prev, preparedAction];
        });

        if (payload.title?.trim()) {
          setTitle(`Update Valuable Action #${actionId.toString()}: ${payload.title.trim()}`);
        }
        setSummary(`Update Valuable Action #${actionId.toString()}`);
        setDescription(
          `Template valuable_action preloaded from admin edit payload.\n\nEvidence CID: ${payload.metadataCid ?? ""}\nRule Summary: ${payload.ruleSummary ?? ""}`
        );
        setStatusMessage("Valuable Action update action preloaded with complete payload.");
      } catch {
        setErrorMessage("Unable to parse Valuable Action edit payload from session storage.");
      } finally {
        valuableActionTemplateApplied.current = true;
      }
      return;
    }

    // Members propose valuable actions directly (SHI-238); governance only activates a pending action.
    setStatusMessage(
      "Members propose Valuable Actions from the Valuable Actions page. Select a pending action there to create its activation proposal."
    );
    valuableActionTemplateApplied.current = true;
  }, [chainId, communityId, moduleAddressMap, publicClient, valuableActionTemplate]);

  const moduleCallApplied = useRef(false);
  useEffect(() => {
    if (!moduleCallTemplate || moduleCallApplied.current || typeof window === "undefined") return;
    const draft = parseCallDraft(readGovernanceDraft(moduleCallDraftKey(communityId)));
    if (!draft) {
      setStatusMessage("Module call template selected, but no prepared call was found. Prepare it from the admin screen.");
      moduleCallApplied.current = true;
      return;
    }
    const targetAddress = resolveActionTarget(draft.targetId);
    if (!targetAddress) return; // modules still loading
    // Never move a prepared call to another contract, e.g. a token installed after the call was prepared for another one
    if (draft.target && draft.target.toLowerCase() !== targetAddress.toLowerCase()) {
      setErrorMessage(`This call was prepared for ${draft.target}, but the target is now ${targetAddress}. It was not loaded: prepare it again.`);
      moduleCallApplied.current = true;
      return;
    }
    try {
      const definition = getTargetDefinition(draft.targetId);
      const item = definition.abi.find((entry) => entry.type === "function" && entry.name === draft.functionName) as
        | AbiFunction
        | undefined;
      if (!item) throw new Error(`Unknown function ${draft.functionName}`);
      // Canonical form (struct inputs expanded): the composer allowlist matches on it.
      const signature = toFunctionSignature(item);
      const calldata = encodeFunctionData({ abi: definition.abi, functionName: draft.functionName, args: draft.args });
      setActions((prev) =>
        prev.some((a) => a.calldata === calldata && a.target === targetAddress)
          ? prev
          : [
              ...prev,
              {
                targetId: draft.targetId,
                target: targetAddress,
                value: 0n,
                calldata,
                targetLabel: definition.label,
                functionSignature: signature,
                argsPreview: draft.args.map((arg) =>
                  typeof arg === "object" ? JSON.stringify(arg, (_key, v) => (typeof v === "bigint" ? v.toString() : v)) : String(arg)
                ),
              },
            ]
      );
      setTitle(draft.summary);
      setSummary(draft.summary);
      setStatusMessage("Prepared module call loaded.");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Unable to load the prepared module call.");
    }
    moduleCallApplied.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chainId, communityId, moduleAddressMap, moduleCallTemplate]);

  const treasurySpendApplied = useRef(false);
  const treasuryAdapter = modules?.treasuryAdapter;
  useEffect(() => {
    if (!treasurySpendTemplate || treasurySpendApplied.current || typeof window === "undefined") return;
    // The draft is checked against THIS community's Safe and adapter, so wait until the module record is known.
    if (!treasurySafe || !treasuryAdapter) return;
    treasurySpendApplied.current = true;
    const msg = getTreasurySpendI18n(getClientLocale());
    const stored = parseSpendDraft(window.sessionStorage.getItem(spendDraftKey(communityId)));
    if (!stored || stored.length === 0) {
      setStatusMessage(msg.composer.noPreparedSpend);
      return;
    }
    if (!validateSpendDraftTargets(stored, { safe: treasurySafe, adapter: treasuryAdapter })) {
      setErrorMessage(msg.composer.invalidDraft);
      return;
    }
    const prepared = spendDraftToPreparedActions(stored);
    setActions((prev) => [...prev, ...prepared.filter((row) => !prev.some((a) => a.calldata === row.calldata && a.target === row.target))]);
    setTitle(stored[0]?.summary || msg.summaries.defaultTitle);
    setSummary(stored.map((a) => a.summary).join("; "));
    setStatusMessage(msg.composer.loaded);
  }, [communityId, treasurySpendTemplate, treasurySafe, treasuryAdapter]);

  function resolveActionTarget(targetId: ActionTargetId): Address | null {
    try {
      return resolveTargetAddress(targetId, chainId, moduleAddressMap);
    } catch {
      return null;
    }
  }

  function handleRemoveAction(index: number) {
    setActions((prev) => prev.filter((_, current) => current !== index));
  }

  function handleMoveAction(index: number, direction: -1 | 1) {
    setActions((prev) => {
      const next = index + direction;
      if (next < 0 || next >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(next, 0, item);
      return copy;
    });
  }

  async function uploadProposalMetadata() {
    const payload = {
      type: "governanceProposal",
      version: "1",
      title: title.trim(),
      summary: summary.trim(),
      bodyMarkdown: description.trim(),
      mode: proposalMode,
      numOptions: proposalMode === "multi_choice" ? numOptions : null,
      communityId,
      createdAt: new Date().toISOString(),
      actions: actions.map((action) => ({
        target: action.target,
        value: action.value.toString(),
        calldata: action.calldata,
        functionSignature: action.functionSignature,
        targetId: action.targetId,
        targetLabel: action.targetLabel,
        argsPreview: action.argsPreview
      }))
    };

    const response = await fetch("/api/ipfs/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payload })
    });

    const json = (await response.json()) as { cid?: string; error?: string };
    if (!response.ok || !json.cid) {
      throw new Error(json.error ?? "Failed to upload proposal metadata to IPFS");
    }

    return json.cid;
  }

  async function handleSubmit() {
    setErrorMessage(null);
    setSuccessMessage(null);

    if (accountStatus !== "connected") {
      setErrorMessage("Connect your wallet before submitting a proposal.");
      return;
    }

    if (!modules?.governor) {
      setErrorMessage(moduleMissingText(modulesRead, "Governor module is missing for this community."));
      return;
    }

    if (!title.trim()) {
      setErrorMessage("Proposal title is required.");
      return;
    }

    if (!summary.trim()) {
      setErrorMessage("Proposal summary is required.");
      return;
    }

    if (!description.trim()) {
      setErrorMessage("Proposal details are required.");
      return;
    }

    if (!actions.length) {
      setErrorMessage("At least one action is required.");
      return;
    }

    const rawIntent = {
      communityId,
      governorAddress: modules.governor,
      mode: proposalMode,
      targets: actions.map((action) => action.target),
      values: actions.map((action) => action.value),
      calldatas: actions.map((action) => action.calldata),
      description,
      numOptions: proposalMode === "multi_choice" ? numOptions : undefined,
      actions
    } as const;

    const allowlistGuard = validateComposerAllowlist({
      intent: rawIntent,
      chainId,
      moduleAddressMap,
      allowlistedSignaturesByTarget
    });

    if (!allowlistGuard.ok) {
      setErrorMessage(allowlistGuard.message);
      return;
    }

    if (!publicClient) {
      setErrorMessage("Public client unavailable for transaction confirmation.");
      return;
    }

    try {
      setIsSubmitting(true);
      // Busy before awaiting, so the button cannot start a second submission meanwhile.
      const refused = await projectFactory.recheck(actions);
      if (refused) {
        setErrorMessage(refused);
        return;
      }
      setIsUploadingMetadata(true);
      setStatusMessage("Uploading proposal metadata to IPFS...");

      const proposalCid = await uploadProposalMetadata();
      const intent = {
        ...rawIntent,
        description: proposalCid
      };

      setIsUploadingMetadata(false);
      setStatusMessage("Preparing wallet confirmation...");

      const result = await submitDirectProposal({
        intent,
        routeCommunityId: communityId,
        resolvedGovernorAddress: modules.governor,
        connectedChainId: chainId,
        expectedChainId,
        governorAbi: COMMUNITY_MODULE_ABIS.governor,
        writeContractAsync,
        publicClient,
        submitLock: submitLock.current
      });

      setStatusMessage(result.routing.userMessage);
      setSuccessMessage(
        result.creation.proposalId !== null
          ? `Proposal created: ${result.creation.proposalId.toString()} (CID: ${proposalCid})`
          : `Transaction confirmed: ${result.creation.txHash} (CID: ${proposalCid})`
      );

      setTitle("");
      setSummary("");
      setDescription("");

      router.push(result.routing.href as never);
    } catch (error) {
      const mapped = classifySubmitError(error);
      setErrorMessage(mapped.message);
      setStatusMessage(null);
    } finally {
      setIsUploadingMetadata(false);
      setIsSubmitting(false);
    }
  }

  const composerSection =
    composerMode === "guided" ? (
      <GuidedActionBuilder
        targetAvailability={targetAvailabilityMap}
        allowlistedSignatureMap={allowlistedSignaturesByTarget as Record<ActionTargetId, Set<string>>}
        resolveTargetAddress={resolveActionTarget}
        onAddAction={(action) => setActions((prev) => [...prev, action])}
      />
    ) : (
      <ExpertActionBuilder
        targetAvailability={targetAvailabilityMap}
        allowlistedSignatureMap={allowlistedSignaturesByTarget as Record<ActionTargetId, Set<string>>}
        resolveTargetAddress={resolveActionTarget}
        onAddAction={(action) => setActions((prev) => [...prev, action])}
      />
    );

  return (
    <DirectProposalCreateComponent
      communityId={communityId}
      composerMode={composerMode}
      proposalMode={proposalMode}
      numOptions={numOptions}
      title={title}
      summary={summary}
      description={description}
      actions={actions}
      isSubmitting={isSubmitting || isUploadingMetadata}
      errorMessage={errorMessage}
      onRetryModules={!modules && modulesRead.isError ? modulesRead.refetch : undefined}
      successMessage={successMessage}
      statusMessage={statusMessage}
      onComposerModeChange={setComposerMode}
      onProposalModeChange={setProposalMode}
      onNumOptionsChange={setNumOptions}
      onTitleChange={setTitle}
      onSummaryChange={setSummary}
      onDescriptionChange={setDescription}
      onSubmit={() => void handleSubmit()}
      onRemoveAction={handleRemoveAction}
      onMoveAction={handleMoveAction}
      composerSection={composerSection}
      actionsSection={<ActionsTable actions={actions} onRemove={handleRemoveAction} onMove={handleMoveAction} />}
    />
  );
}
