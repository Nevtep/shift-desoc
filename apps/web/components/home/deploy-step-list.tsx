"use client";

import { Check, Loader2 } from "lucide-react";
import type { AuthorityMode, DeploymentStepState } from "../../lib/deploy/types";
import { STEP_META, WIZARD_STEP_ORDER, getPlannedTransactions, type PlannedTransaction } from "../../lib/deploy/wizard-machine";
import { getI18n } from "../../lib/i18n";
import { getWizardPrereqsI18n } from "../../lib/deploy/i18n-wizard-prereqs";
import { DeploySafeTreasuryPanel, type SafeTreasuryInfo } from "./deploy-step-safe-treasury";

type Props = {
  steps: DeploymentStepState[];
  betweenTxListAndStepper?: React.ReactNode;
  authorityMode?: AuthorityMode | "";
  /** True when the admin filled the initialization form, so one more transaction is planned (SHI-203). */
  hasInitialization?: boolean;
  /** SHI-236: founder wallets other than the deployer; each needs one more admission transaction. */
  founderAdmissions?: number;
  /** SHI-295: the admin gave a commerce arbitrator, so one more transaction is planned. */
  hasArbitrator?: boolean;
  hasInvestmentArbitrator?: boolean;
  hasWorkOffersArbitrator?: boolean;
  /** Builds the explorer URL for a confirmed transaction hash. */
  txUrl?: (txHash: `0x${string}`) => string;
  /** SHI-247 S8: Safe/guard facts for the PROVISION_TREASURY_SAFE panel; the panel is hidden when omitted. */
  safeTreasury?: SafeTreasuryInfo;
};

function TxItem({
  index,
  total,
  confirmed,
  isCurrent,
  isFailed,
  stepKey,
  authorityMode,
  txHash,
  txUrl,
  planned,
  t
}: {
  index: number;
  total: number;
  confirmed: number;
  isCurrent: boolean;
  /** The step failed: the first unconfirmed transaction is the one Resume will retry. */
  isFailed?: boolean;
  stepKey: string;
  authorityMode?: AuthorityMode | "";
  txHash?: `0x${string}`;
  txUrl?: (txHash: `0x${string}`) => string;
  planned?: PlannedTransaction;
  t: ReturnType<typeof getI18n>["deploySteps"];
}) {
  const SHORT_LABELS: Record<string, string> = {
    PRECHECKS: t.preflight,
    PROVISION_TREASURY_SAFE: t.treasurySafe,
    DEPLOY_STACK: t.deployLayers,
    CONFIGURE_ACCESS_PERMISSIONS: t.wireRegistry,
    FINALIZE_AUTHORITY_MODE: t.handoff,
    VERIFY_DEPLOYMENT: t.verify
  };
  const TX_LABELS: Record<string, string> = {
    PROVISION_TREASURY_SAFE: t.treasurySafe,
    DEPLOY_STACK: t.layerDeployment,
    CONFIGURE_ACCESS_PERMISSIONS: t.permissionWiring,
    FINALIZE_AUTHORITY_MODE: t.adminHandoff
  };
  const prereqs = getWizardPrereqsI18n();
  const purposes = { ...t.plannedPurpose, ...prereqs.plannedPurpose };
  const PLANNED_LABELS: Record<PlannedTransaction["id"], string> = {
    ...prereqs.plannedLabels,
    bootstrapCommunity: t.bootstrapRegistry,
    bootstrapAccessAndRuntime: t.applyWiring,
    bootstrapMembership: t.admitFounder,
    admitFounderMember: t.admitFounderMember,
    bootstrapInitialization: t.initializeCommunity,
    setExtensionModule: t.registerInvites,
    grantTimelockProposer: t.grantTimelockProposer,
    grantTimelockExecutor: t.grantTimelockExecutor,
    grantTimelockCanceller: t.grantTimelockCanceller,
    renounceTimelockAdmin: t.renounceTimelockAdmin,
    grantTimelockAdmin: t.grantTimelock,
    createTreasurySafe: t.createTreasurySafe,
    deployTreasuryGuard: t.deployTreasuryGuard,
    installModuleGuard: t.installModuleGuard,
    installTransactionGuard: t.installTransactionGuard,
    setAdapterGuard: t.setAdapterGuard,
    bindGuardTimelock: t.bindGuardTimelock,
    setCohortParamController: t.setCohortParamController,
    setHousingParamController: t.setHousingParamController,
    setHousingTreasury: t.setHousingTreasury,
    handoffTreasurySafe: t.handoffTreasurySafe,
    transferRegistryAdmin: t.transferRegistryAdmin,
    revokeCoordinatorAdmin: t.revokeBootstrap,
    revokeDeployerAdmin: t.revokeDeployer
  };
  const done = index < confirmed;
  const inProgress = isCurrent && index === confirmed;
  const failedHere = Boolean(isFailed) && index === confirmed;
  const baseLabel = planned ? PLANNED_LABELS[planned.id] : stepKey === "DEPLOY_STACK" ? t.layerDeployment : TX_LABELS[stepKey] ?? t.transaction;

  return (
    <div
      className={`flex items-center gap-3 rounded-lg border border-border bg-background/80 px-3 py-2 text-sm transition-colors ${
        done
          ? "border-primary/50"
          : inProgress
            ? "border-primary/50"
            : ""
      }`}
    >
      <span className="flex size-6 shrink-0 items-center justify-center">
        {done ? (
          <Check className="h-4 w-4 text-primary" aria-hidden />
        ) : inProgress ? (
          <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden />
        ) : (
          <span className="text-xs font-medium text-muted-foreground">{index + 1}</span>
        )}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <span className={done ? "font-medium text-primary" : inProgress ? "font-medium text-foreground" : "text-muted-foreground"}>
          {baseLabel} {index + 1} {t.of} {total}
          {done ? ` — ${t.confirmed}` : inProgress ? ` — ${t.confirming}` : failedHere ? ` — ${t.failed}` : ` — ${t.pending}`}
        </span>
        {failedHere ? (
          <span className="text-xs text-destructive">{t.resumeRetriesThis}</span>
        ) : null}
        {planned ? (
          <>
            <span className="break-all font-mono text-xs text-muted-foreground">
              {planned.contract}.{planned.functionName}
            </span>
            <span data-testid="planned-tx-purpose" className="break-words text-xs text-muted-foreground/90">
              {purposes[planned.id]}
            </span>
          </>
        ) : null}
        {done && txHash && txUrl ? (
          <a
            href={txUrl(txHash)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-primary underline underline-offset-2 hover:text-primary/80"
          >
            {t.txExplorer}
          </a>
        ) : null}
      </div>
    </div>
  );
}

export function DeployStepList({ steps, betweenTxListAndStepper, authorityMode, hasInitialization, founderAdmissions, hasArbitrator, hasInvestmentArbitrator, hasWorkOffersArbitrator, txUrl, safeTreasury }: Props) {
  const t = getI18n().deploySteps;
  const SHORT_LABELS: Record<string, string> = {
    PRECHECKS: t.preflight,
    PROVISION_TREASURY_SAFE: t.treasurySafe,
    DEPLOY_STACK: t.deployLayers,
    CONFIGURE_ACCESS_PERMISSIONS: t.wireRegistry,
    FINALIZE_AUTHORITY_MODE: t.handoff,
    VERIFY_DEPLOYMENT: t.verify
  };
  const order = steps.length > 0 ? steps : WIZARD_STEP_ORDER.map((key) => ({
    key,
    name: STEP_META[key].name,
    purpose: STEP_META[key].purpose,
    status: "pending" as const,
    expectedTxCount: STEP_META[key].expectedTxCount,
    confirmedTxCount: 0,
    txHashes: [] as `0x${string}`[]
  }));
  const currentIdx = order.findIndex((s) => s.status !== "succeeded");
  const idx = currentIdx < 0 ? order.length - 1 : Math.max(0, currentIdx);

  const currentStep = order[idx];
  // Steps 3 and 4 have a fixed plan known before the first signature; the total never grows past it.
  const plannedTxs = currentStep ? getPlannedTransactions(currentStep.key, authorityMode, { initialization: hasInitialization, founderAdmissions, arbitrator: hasArbitrator, investmentArbitrator: hasInvestmentArbitrator, workOffersArbitrator: hasWorkOffersArbitrator }) : [];
  const currentStepTxSlots =
    plannedTxs.length > 0
      ? plannedTxs.length
      : currentStep?.status === "running"
        ? Math.max(currentStep.expectedTxCount, currentStep.confirmedTxCount + 1)
        : currentStep?.expectedTxCount ?? 0;
  const stepFailed = currentStep?.status === "failed" && plannedTxs.length > 0;
  const hasTxList =
    currentStep && currentStepTxSlots > 0 && (currentStep.status === "running" || stepFailed);

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col items-center gap-6 pt-2">
      {hasTxList ? (
        <div className="w-full space-y-2">
          <div className="space-y-1 text-center">
            <p className="text-sm font-medium text-muted-foreground">
              {SHORT_LABELS[currentStep.key] ?? currentStep.name}
            </p>
            <p className="text-xs text-muted-foreground/90">
              {currentStep.purpose ?? STEP_META[currentStep.key].purpose}
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {Array.from({ length: currentStepTxSlots }, (_, i) => (
              <TxItem
                key={i}
                index={i}
                total={currentStepTxSlots}
                confirmed={currentStep.confirmedTxCount}
                isCurrent={currentStep.status === "running"}
                isFailed={stepFailed}
                stepKey={currentStep.key}
                authorityMode={authorityMode}
                txHash={currentStep.txHashes?.[i]}
                txUrl={txUrl}
                planned={plannedTxs[i]}
                t={t}
              />
            ))}
          </div>
        </div>
      ) : null}
      {safeTreasury ? (
        <DeploySafeTreasuryPanel
          {...safeTreasury}
          status={order.find((s) => s.key === "PROVISION_TREASURY_SAFE")?.status ?? "pending"}
        />
      ) : null}
      {betweenTxListAndStepper}
      <div className="flex w-full items-start justify-center gap-1 sm:gap-2">
        {order.map((step, i) => {
          const isDone = i < idx || (i === idx && step.status === "succeeded");
          const isCurrent = i === idx;
          const label = SHORT_LABELS[step.key] ?? step.name;
          return (
            <div key={step.key} className="flex items-start">
              <div className="flex max-w-[6.5rem] flex-col items-center gap-1 text-center sm:max-w-[8rem]">
                <div
                  className={`flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-medium transition-colors sm:size-10 ${
                    isDone
                      ? "bg-primary text-primary-foreground"
                      : isCurrent
                        ? "ring-2 ring-primary ring-offset-2 ring-offset-background bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground"
                  }`}
                >
                  {isDone ? <Check className="h-4 w-4 sm:h-5 sm:w-5" /> : i + 1}
                </div>
                <span
                  className={`max-w-[6rem] truncate text-[10px] sm:max-w-[8rem] sm:text-xs ${
                    isCurrent ? "font-semibold text-foreground" : "text-muted-foreground"
                  }`}
                  title={step.name}
                >
                  {label}
                </span>
                <span
                  className={`line-clamp-2 text-[9px] leading-tight sm:text-[10px] ${
                    isCurrent ? "text-foreground/80" : "text-muted-foreground/80"
                  }`}
                  title={step.purpose ?? STEP_META[step.key].purpose}
                >
                  {step.purpose ?? STEP_META[step.key].purpose}
                </span>
              </div>
              {i < order.length - 1 ? (
                <div
                  className={`mx-0.5 mt-5 h-0.5 w-4 shrink-0 sm:mx-1 sm:w-8 ${
                    i < idx ? "bg-primary" : "bg-muted"
                  }`}
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
