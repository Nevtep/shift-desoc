"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import { useWriteContract } from "../../hooks/useWriteContract";
import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "../../hooks/useCommunityModules";
import { useJuryDraw } from "../../hooks/useJuryDraw";
import { juryErrorText, payForJury, type DrawPayClient } from "../../lib/engagements/jury-draw";
import { extractSubmittedEngagementId } from "../../lib/engagements/submit-receipt";
import { EngagementSubmissionTracker } from "./engagement-submission-tracker";
import { SubmitEligibilityNotice, useSubmitEligibility } from "./engagement-submit-eligibility";
import { canRequestJury, JuryPriceNotice } from "./jury-price-notice";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { Input } from "../ui/input";
import { Button } from "../ui/button";
import { moduleMissingText } from "../../lib/community-module-read";

type SubmitFormProps = {
  /** Overrides for the post-submit indexer polling (tests). */
  indexerPollIntervalMs?: number;
  indexerTimeoutMs?: number;
  /** Work for a task whose community, action and Engagements contract are already decided (work offers). */
  fixed?: { communityId: number; typeId: number; engagements: `0x${string}`; onSubmitted?: () => void };
};

export function EngagementSubmitForm({ indexerPollIntervalMs, indexerTimeoutMs, fixed }: SubmitFormProps = {}) {
  const t = getEngagementsUiI18n().submit;
  const shared = getEngagementsUiI18n().shared;
  const router = useRouter();
  const chainId = useChainId();
  const { address, status } = useAccount();
  const { writeContractAsync, isPending } = useWriteContract();

  const [typeId, setTypeId] = useState(fixed ? String(fixed.typeId) : "1");
  const [communityId, setCommunityId] = useState(fixed ? String(fixed.communityId) : "1");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [evidenceLinks, setEvidenceLinks] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [submission, setSubmission] = useState<{
    txHash: string;
    communityId: number;
    engagementId: number | null;
    engagements: `0x${string}`;
  } | null>(null);
  const publicClient = usePublicClient();

  const isConnected = status === "connected";

  const communityIdNum = Number(communityId);
  const modulesRead = useCommunityModules({
    communityId: Number.isFinite(communityIdNum) ? communityIdNum : undefined,
    chainId,
    enabled: true
  });
  const { modules } = modulesRead;
  const engagementsAddress = fixed?.engagements ?? modules?.engagementsManager;
  const eligibility = useSubmitEligibility({
    engagements: engagementsAddress,
    participant: address,
    typeId: Number(typeId),
    refreshKey: submission
  });
  const jury = useJuryDraw({ engagements: communityIdNum > 0 ? engagementsAddress : undefined, typeId: Number(typeId) });
  const disabled = !isConnected || isPending || isUploading || eligibility?.ok === false || !canRequestJury(jury);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSubmission(null);

    const typeIdNum = Number(typeId);
    if (!Number.isFinite(communityIdNum) || communityIdNum <= 0) {
      setFormError(t.invalidCommunityId);
      return;
    }
    if (!Number.isFinite(typeIdNum) || typeIdNum <= 0) {
      setFormError(t.invalidActionId);
      return;
    }
    if (!title.trim() || !description.trim()) {
      setFormError(t.titleAndDescriptionRequired);
      return;
    }

    const evidence = evidenceLinks
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((link, idx) => ({
        cid: link.startsWith("ipfs://") ? link.replace("ipfs://", "") : link,
        title: `Evidence ${idx + 1}`
      }));

    try {
      setIsUploading(true);
      const uploadRes = await fetch("/api/ipfs/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          payload: {
            type: "claimEvidence",
            evidence,
            summary: description,
            title,
            submittedBy: address,
            submittedAt: new Date().toISOString()
          }
        })
      });

      const uploadJson = (await uploadRes.json()) as { cid?: string; error?: string };
      if (!uploadRes.ok || !uploadJson.cid) {
        throw new Error(uploadJson.error ?? t.uploadFailed);
      }

      if (!engagementsAddress) {
        throw new Error(moduleMissingText(modulesRead, shared.engagementsModuleMissing));
      }

      const contractAddress = engagementsAddress;
      const abi = COMMUNITY_MODULE_ABIS.engagements;

      if (!publicClient || !address) throw new Error(t.connectToSubmit);
      const txHash = await payForJury(publicClient as DrawPayClient, writeContractAsync, {
        address: contractAddress,
        functionName: "submit",
        args: [BigInt(typeIdNum), uploadJson.cid],
        typeId: BigInt(typeIdNum),
        account: address
      });

      // Only claim "confirmed" once the chain has the receipt; the id comes from the emitted event.
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") {
        throw new Error(t.reverted);
      }
      setSubmission({
        txHash,
        communityId: communityIdNum,
        engagementId: extractSubmittedEngagementId(receipt.logs, abi, contractAddress),
        engagements: contractAddress
      });
      setTitle("");
      setDescription("");
      setEvidenceLinks("");
      router.refresh();
      fixed?.onSubmitted?.();
    } catch (err) {
      console.error(err);
      setFormError(juryErrorText(err, getEngagementsUiI18n().juryErrors) || t.failed);
    } finally {
      setIsUploading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="card">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{t.title}</h2>
        <p className="text-sm text-muted-foreground">
          {t.intro}
        </p>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {fixed ? null : (
          <>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">{t.communityId}</span>
              <Input
                required
                value={communityId}
                onChange={(e) => setCommunityId(e.target.value)}
                className="rounded border border-border bg-background px-3 py-2"
                placeholder="1"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">{t.valuableActionId}</span>
              <Input
                required
                value={typeId}
                onChange={(e) => setTypeId(e.target.value)}
                className="rounded border border-border bg-background px-3 py-2"
                placeholder="1"
              />
            </label>
          </>
        )}
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t.evidenceCids}</span>
          <Input
            value={evidenceLinks}
            onChange={(e) => setEvidenceLinks(e.target.value)}
            className="rounded border border-border bg-background px-3 py-2"
            placeholder={t.evidencePlaceholder}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="text-muted-foreground">{t.titleLabel}</span>
          <Input
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="rounded border border-border bg-background px-3 py-2"
            placeholder={t.titlePlaceholder}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="text-muted-foreground">{t.description}</span>
          <textarea
            required
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="min-h-[140px] rounded border border-border bg-background px-3 py-2"
            placeholder={t.descriptionPlaceholder}
          />
        </label>
      </div>

      <div className="mt-4">
        <JuryPriceNotice communityId={communityIdNum} jury={jury} />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button
 type="submit"
 disabled={disabled}

 >
          {isPending || isUploading ? shared.submitting : t.submitButton}
        </Button>
        {!isConnected ? <span className="text-xs text-destructive">{t.connectToSubmit}</span> : null}
        <SubmitEligibilityNotice eligibility={eligibility} />
        {formError ? (
          <span role="alert" className="text-xs text-destructive">
            {formError}
          </span>
        ) : null}
      </div>
      {submission ? (
        <EngagementSubmissionTracker
          {...submission}
          pollIntervalMs={indexerPollIntervalMs}
          timeoutMs={indexerTimeoutMs}
        />
      ) : null}
    </form>
  );
}
