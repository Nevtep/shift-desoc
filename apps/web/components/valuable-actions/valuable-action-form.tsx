"use client";

import { useMemo, useState } from "react";

import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { Input } from "../ui/input";
import { Select } from "../ui/select";
import { Button } from "../ui/button";

export type ValuableActionFormValue = {
  title: string;
  metadataCid: string;
  ruleSummary: string;
  evidenceSummary: string;
  evidenceRequirements: string;
  verificationChecklist: string;
  referenceLinks: string;
  category: "ENGAGEMENT_ONE_SHOT" | "POSITION_ASSIGNMENT" | "INVESTMENT" | "CREDENTIAL";
  verifierPolicy: "NONE" | "FIXED" | "ROLE_BASED" | "JURY" | "MULTISIG";
  membershipTokenReward: number;
  communityTokenReward: number;
  jurorsMin: number;
  panelSize: number;
  verifyWindow: number;
  cooldownPeriod: number;
  revocable: boolean;
  proposalThreshold: string;
};

type Props = {
  initialValue?: Partial<ValuableActionFormValue>;
  onSubmit: (value: ValuableActionFormValue) => void | Promise<void>;
};

function parseMultiline(value: string) {
  return value
    .split("\n")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function validateValuableActionForm(
  value: ValuableActionFormValue,
  options?: { allowExistingMetadataCid?: boolean }
) {
  const t = getEngagementsUiI18n().valuableActions.form;
  const errors: string[] = [];
  if (!value.title.trim()) errors.push(t.titleRequired);
  const needsEvidenceSpec = !(options?.allowExistingMetadataCid && value.metadataCid.trim());
  if (needsEvidenceSpec && !value.evidenceSummary.trim()) errors.push(t.evidenceSummaryRequired);
  if (needsEvidenceSpec && parseMultiline(value.evidenceRequirements).length === 0) errors.push(t.evidenceItemRequired);
  if (value.membershipTokenReward < 0 || value.communityTokenReward < 0) errors.push(t.rewardsNonNegative);
  if (value.panelSize <= 0) errors.push(t.panelSizePositive);
  if (value.jurorsMin <= 0 || value.jurorsMin > value.panelSize) errors.push(t.minApprovalsRange);
  if (value.verifyWindow <= 0) errors.push(t.verifyWindowPositive);
  if (value.cooldownPeriod <= 0) errors.push(t.cooldownPositive);
  return errors;
}

export function ValuableActionForm({ initialValue, onSubmit }: Props) {
  const t = getEngagementsUiI18n().valuableActions.form;
  const [title, setTitle] = useState(initialValue?.title ?? "");
  const [metadataCid, setMetadataCid] = useState(initialValue?.metadataCid ?? "");
  const [ruleSummary, setRuleSummary] = useState(initialValue?.ruleSummary ?? "");
  const [evidenceSummary, setEvidenceSummary] = useState(initialValue?.evidenceSummary ?? "");
  const [evidenceRequirements, setEvidenceRequirements] = useState(initialValue?.evidenceRequirements ?? "");
  const [verificationChecklist, setVerificationChecklist] = useState(initialValue?.verificationChecklist ?? "");
  const [referenceLinks, setReferenceLinks] = useState(initialValue?.referenceLinks ?? "");
  const [category, setCategory] = useState<ValuableActionFormValue["category"]>(initialValue?.category ?? "ENGAGEMENT_ONE_SHOT");
  const [verifierPolicy, setVerifierPolicy] = useState<ValuableActionFormValue["verifierPolicy"]>(initialValue?.verifierPolicy ?? "JURY");
  const [membershipTokenReward, setMembershipTokenReward] = useState(initialValue?.membershipTokenReward ?? 0);
  const [communityTokenReward, setCommunityTokenReward] = useState(initialValue?.communityTokenReward ?? 0);
  const [jurorsMin, setJurorsMin] = useState(initialValue?.jurorsMin ?? 3);
  const [panelSize, setPanelSize] = useState(initialValue?.panelSize ?? 5);
  const [verifyWindow, setVerifyWindow] = useState(initialValue?.verifyWindow ?? 604800);
  const [cooldownPeriod, setCooldownPeriod] = useState(initialValue?.cooldownPeriod ?? 86400);
  const [revocable, setRevocable] = useState(initialValue?.revocable ?? true);
  const [proposalThreshold, setProposalThreshold] = useState(initialValue?.proposalThreshold ?? "0");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [uploadedCid, setUploadedCid] = useState(initialValue?.metadataCid ?? "");

  const value = useMemo(
    () => ({
      title,
      metadataCid,
      ruleSummary,
      evidenceSummary,
      evidenceRequirements,
      verificationChecklist,
      referenceLinks,
      category,
      verifierPolicy,
      membershipTokenReward,
      communityTokenReward,
      jurorsMin,
      panelSize,
      verifyWindow,
      cooldownPeriod,
      revocable,
      proposalThreshold,
    }),
    [
      title,
      metadataCid,
      ruleSummary,
      evidenceSummary,
      evidenceRequirements,
      verificationChecklist,
      referenceLinks,
      category,
      verifierPolicy,
      membershipTokenReward,
      communityTokenReward,
      jurorsMin,
      panelSize,
      verifyWindow,
      cooldownPeriod,
      revocable,
      proposalThreshold,
    ]
  );
  const errors = useMemo(
    () => validateValuableActionForm(value, { allowExistingMetadataCid: Boolean(initialValue?.metadataCid) }),
    [initialValue?.metadataCid, value]
  );

  return (
    <form
      className="space-y-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setSubmitError(null);
        if (errors.length) return;

        const hasInlineEvidence =
          evidenceSummary.trim().length > 0 ||
          evidenceRequirements.trim().length > 0 ||
          verificationChecklist.trim().length > 0 ||
          referenceLinks.trim().length > 0;

        let nextMetadataCid = metadataCid;

        try {
          if (!nextMetadataCid || hasInlineEvidence) {
            setIsUploading(true);

            const payload = {
              type: "valuableActionEvidenceSpec",
              version: "1",
              title: title.trim(),
              category,
              verifierPolicy,
              ruleSummary: ruleSummary.trim(),
              evidenceSummary: evidenceSummary.trim(),
              requiredEvidence: parseMultiline(evidenceRequirements),
              verificationChecklist: parseMultiline(verificationChecklist),
              references: parseMultiline(referenceLinks),
              createdAt: new Date().toISOString(),
            };

            const uploadResponse = await fetch("/api/ipfs/upload", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ payload }),
            });

            const uploadJson = (await uploadResponse.json()) as { cid?: string; error?: string };
            if (!uploadResponse.ok || !uploadJson.cid) {
              throw new Error(uploadJson.error ?? t.uploadFailed);
            }

            nextMetadataCid = uploadJson.cid;
            setMetadataCid(nextMetadataCid);
            setUploadedCid(nextMetadataCid);
          }

          await onSubmit({
            ...value,
            metadataCid: nextMetadataCid,
          });
        } catch (error) {
          setSubmitError(error instanceof Error ? error.message : t.prepareFailed);
        } finally {
          setIsUploading(false);
        }
      }}
    >
      <label className="block text-sm">
        <span className="mb-1 block">{t.titleLabel}</span>
        <Input aria-label={t.titleAria} className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        <span className="mt-1 block text-xs text-muted-foreground">{t.titleHint}</span>
      </label>
      <label className="block text-sm">
        <span className="mb-1 block">{t.ruleSummary}</span>
        <textarea aria-label={t.ruleSummaryAria} className="input" value={ruleSummary} onChange={(e) => setRuleSummary(e.target.value)} />
      </label>

      <section className="space-y-2 rounded-xl border border-border p-3" aria-label="valuable-action-evidence-spec">
        <h4 className="text-sm font-semibold">{t.evidenceSpec}</h4>
        <p className="text-xs text-muted-foreground">
          {t.evidenceSpecHint}
        </p>
        <label className="block text-sm">
          <span className="mb-1 block">{t.evidenceSummary}</span>
          <textarea
            aria-label={t.evidenceSummaryAria}
            className="input"
            value={evidenceSummary}
            onChange={(e) => setEvidenceSummary(e.target.value)}
            placeholder={t.evidenceSummaryPlaceholder}
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t.requiredEvidence}</span>
          <textarea
            aria-label={t.requiredEvidenceAria}
            className="input"
            value={evidenceRequirements}
            onChange={(e) => setEvidenceRequirements(e.target.value)}
            placeholder={t.requiredEvidencePlaceholder}
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t.checklist}</span>
          <textarea
            aria-label={t.checklistAria}
            className="input"
            value={verificationChecklist}
            onChange={(e) => setVerificationChecklist(e.target.value)}
            placeholder={t.checklistPlaceholder}
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t.referenceLinks}</span>
          <textarea
            aria-label={t.referenceLinksAria}
            className="input"
            value={referenceLinks}
            onChange={(e) => setReferenceLinks(e.target.value)}
            placeholder={t.referenceLinksPlaceholder}
          />
        </label>
      </section>

      <div className="grid gap-3 md:grid-cols-2">
        <label className="block text-sm">
          <span className="mb-1 block">{t.category}</span>
          <Select className="input" value={category} onChange={(e) => setCategory(e.target.value as ValuableActionFormValue["category"])}>
            <option value="ENGAGEMENT_ONE_SHOT">{t.categoryOneShot}</option>
            <option value="POSITION_ASSIGNMENT">{t.categoryPosition}</option>
            <option value="INVESTMENT">{t.categoryInvestment}</option>
            <option value="CREDENTIAL">{t.categoryCredential}</option>
          </Select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t.verifierPolicy}</span>
          <Select className="input" value={verifierPolicy} onChange={(e) => setVerifierPolicy(e.target.value as ValuableActionFormValue["verifierPolicy"])}>
            <option value="JURY">{t.policyJury}</option>
            <option value="FIXED">{t.policyFixed}</option>
            <option value="ROLE_BASED">{t.policyRoleBased}</option>
            <option value="MULTISIG">{t.policyMultisig}</option>
            <option value="NONE">{t.policyNone}</option>
          </Select>
        </label>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <label className="block text-sm">
          <span className="mb-1 block">{t.membershipReward}</span>
          <Input type="number" min={0} className="input" value={membershipTokenReward} onChange={(e) => setMembershipTokenReward(Number(e.target.value || 0))} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t.communityReward}</span>
          <Input type="number" min={0} className="input" value={communityTokenReward} onChange={(e) => setCommunityTokenReward(Number(e.target.value || 0))} />
        </label>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <label className="block text-sm">
          <span className="mb-1 block">{t.panelSize}</span>
          <Input type="number" min={1} className="input" value={panelSize} onChange={(e) => setPanelSize(Number(e.target.value || 0))} />
          <span className="mt-1 block text-xs text-muted-foreground">{t.panelSizeHint}</span>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t.minApprovals}</span>
          <Input type="number" min={1} className="input" value={jurorsMin} onChange={(e) => setJurorsMin(Number(e.target.value || 0))} />
          <span className="mt-1 block text-xs text-muted-foreground">{t.minApprovalsHint}</span>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t.verifyWindow}</span>
          <Input type="number" min={1} className="input" value={verifyWindow} onChange={(e) => setVerifyWindow(Number(e.target.value || 0))} />
          <span className="mt-1 block text-xs text-muted-foreground">{t.verifyWindowHint}</span>
        </label>
      </div>

      <button type="button" className="btn-ghost" onClick={() => setShowAdvanced((prev) => !prev)}>
        {showAdvanced ? t.hideAdvanced : t.showAdvanced}
      </button>

      {showAdvanced ? (
        <div className="space-y-3 rounded-xl border border-border p-3">
          <label className="block text-sm">
            <span className="mb-1 block">{t.cooldown}</span>
            <Input type="number" min={1} className="input" value={cooldownPeriod} onChange={(e) => setCooldownPeriod(Number(e.target.value || 0))} />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block">{t.proposalThreshold}</span>
            <Input className="input" value={proposalThreshold} onChange={(e) => setProposalThreshold(e.target.value)} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={revocable} onChange={(e) => setRevocable(e.target.checked)} />
            <span>{t.revocableByGovernance}</span>
          </label>
        </div>
      ) : null}

      {uploadedCid ? <p className="text-xs text-muted-foreground">{t.evidenceSpecCid}: {uploadedCid}</p> : null}
      {errors.length > 0 ? <p className="text-sm text-red-600">{errors[0]}</p> : null}
      {submitError ? <p className="text-sm text-red-600">{submitError}</p> : null}
      <Button type="submit" disabled={isUploading}>
        {isUploading ? t.uploading : t.submit}
      </Button>
    </form>
  );
}
