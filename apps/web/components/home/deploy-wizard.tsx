"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAccount, useChainId } from "wagmi";
import { useRouter, useSearchParams } from "next/navigation";

import Link from "next/link";

import {
  createDefaultDeploymentConfig,
  validateDeploymentConfig,
  validateFounderSetup,
  type CommunityDeploymentConfig
} from "../../lib/deploy/config";
import { useDeployResume } from "../../hooks/useDeployResume";
import { useDeployWizard, type UseDeployWizardOptions } from "../../hooks/useDeployWizard";
import { useMyDeployedCommunities } from "../../hooks/useMyDeployedCommunities";
import { WalletConnect } from "../wallet/wallet-connect";
import { deployDebugLog } from "../../lib/deploy/debug-log";
import { describeDeployError } from "../../lib/deploy/describe-deploy-error";
import { DeployConfigSteps } from "./deploy-config-steps";
import { DeployStepList } from "./deploy-step-list";
import { DeployVerificationResults } from "./deploy-verification-results";
import { RoleHistoryProgress } from "./role-history-progress";
import { OnboardingConnectStep } from "./onboarding-connect-step";
import { countFounderAdmissions, hasInitialization } from "../../lib/deploy/initialization";
import { txExplorerUrl } from "../../lib/engagements/explorer";
import { getI18n } from "../../lib/i18n";

type Props = {
  options?: UseDeployWizardOptions;
};

const FORM_DRAFT_STORAGE_KEY = "shift.manager.deploy.formDraft.v1";

function loadDraft(address?: `0x${string}`, chainId?: number): CommunityDeploymentConfig | null {
  if (!address || !chainId || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${FORM_DRAFT_STORAGE_KEY}:${chainId}:${address.toLowerCase()}`);
    if (!raw) return null;
    // Drafts saved before authority mode existed lack it; default to "not chosen".
    return { ...createDefaultDeploymentConfig(), ...(JSON.parse(raw) as Partial<CommunityDeploymentConfig>) };
  } catch {
    return null;
  }
}

function saveDraft(config: CommunityDeploymentConfig, address?: `0x${string}`, chainId?: number): void {
  if (!address || !chainId || typeof window === "undefined") return;
  window.localStorage.setItem(
    `${FORM_DRAFT_STORAGE_KEY}:${chainId}:${address.toLowerCase()}`,
    JSON.stringify(config)
  );
}

export function DeployWizard({ options }: Props) {
  const t = getI18n().wizard;
  const router = useRouter();
  const searchParams = useSearchParams();
  const designModeFromUrl = searchParams.get("designMode") === "1";
  const [designMode, setDesignMode] = useState(designModeFromUrl);

  useEffect(() => {
    if (designModeFromUrl && !designMode) setDesignMode(true);
  }, [designModeFromUrl, designMode]);

  const { status, address } = useAccount();
  const chainId = useChainId();
  const {
    session,
    preflight,
    verificationResults,
    resumeCandidate,
    error,
    isRunning,
    runPreflight,
    run,
    setSession,
    clearAndStartOver
  } = useDeployWizard({ ...options, designMode: designMode || options?.designMode });
  const { resume, error: resumeError } = useDeployResume();
  const { hasCommunities, isLoading: isLoadingMyCommunities, readError: communitiesReadError, refetch: refetchMyCommunities } = useMyDeployedCommunities();
  const [config, setConfig] = useState<CommunityDeploymentConfig>(() => createDefaultDeploymentConfig());
  const [isResuming, setIsResuming] = useState(false);
  const [resumeBlocked, setResumeBlocked] = useState(false);
  const [completedDismissed, setCompletedDismissed] = useState(false);
  const [wizardExpanded, setWizardExpanded] = useState(false);
  const [wizardClosed, setWizardClosed] = useState(false);
  const [isClient, setIsClient] = useState(false);
  const resumeRequestIdRef = useRef(0);

  useEffect(() => {
    setIsClient(true);
  }, []);

  const isCompleted = session?.status === "completed";
  const isDeploying =
    session != null &&
    (session.status === "in-progress" || session.status === "preflight-blocked" || session.status === "failed");
  const showFullScreen = !isCompleted || !completedDismissed;
  // Knowing whether this wallet already created communities is a convenience hint, never a
  // precondition for creating one (SHI-138): the entry point renders as soon as the wallet is connected.
  const showHomeView =
    status === "connected" &&
    !isDeploying &&
    !isCompleted &&
    (!wizardExpanded || wizardClosed);

  useEffect(() => {
    const draft = loadDraft(address, chainId);
    // A different account/chain starts from its own draft or an empty form, never the previous wallet's input.
    setConfig({
      ...(draft ?? createDefaultDeploymentConfig()),
      treasuryVault: draft?.treasuryVault || address || ""
    });
  }, [address, chainId]);

  useEffect(() => {
    saveDraft(config, address, chainId);
  }, [address, chainId, config]);

  useEffect(() => {
    if (isCompleted) void refetchMyCommunities();
  }, [isCompleted, refetchMyCommunities]);

  // SHI-247 S8 / SHI-303: Safe facts for the PROVISION_TREASURY_SAFE panel; an accepted EOA treasury is labeled staging-only.
  const safeTreasury = useMemo(() => {
    const cfg = session?.deploymentConfig ?? config;
    const eoa = cfg.allowEoaTreasury && cfg.treasuryVault.trim() ? cfg.treasuryVault.trim() : null;
    return {
      chainId: session?.chainId ?? chainId,
      safe: session?.deploymentAddresses?.treasurySafe,
      guard: session?.deploymentAddresses?.treasuryGuard,
      eoaTreasury: eoa
    };
  }, [chainId, config, session]);

  const configValidation = useMemo(() => validateDeploymentConfig(config), [config]);
  const canStart = useMemo(
    () => status === "connected" && configValidation.isValid && !isRunning,
    [configValidation.isValid, isRunning, status]
  );
  const canResume = useMemo(() => status === "connected" && !isRunning, [isRunning, status]);
  const hasResumableSession = Boolean(
    (session?.communityId ?? resumeCandidate?.communityId) && session?.status !== "completed"
  );
  const showResume = hasResumableSession;

  async function handleResume() {
    deployDebugLog("[DeployWizard]", "Resume button clicked", {
      currentSessionId: session?.sessionId,
      currentCommunityId: session?.communityId,
      resumeCandidateCommunityId: resumeCandidate?.communityId,
      connectedStatus: status
    });

    const requestId = ++resumeRequestIdRef.current;
    setIsResuming(true);
    try {
      const resumed = await resume({
        sessionId: (session ?? resumeCandidate)?.sessionId,
        communityId: session?.communityId ?? resumeCandidate?.communityId
      });
      if (requestId !== resumeRequestIdRef.current) return;
      if (!resumed) {
        deployDebugLog("[DeployWizard]", "Resume returned no session");
        return;
      }

      setSession(resumed);
      deployDebugLog("[DeployWizard]", "Resume session loaded", {
        resumedSessionId: resumed.sessionId,
        resumedCommunityId: resumed.communityId,
        resumedStatus: resumed.status,
        hasDeploymentConfig: Boolean(resumed.deploymentConfig)
      });

      // A recovered session may lack a persisted mode: fall back to the form's selection (persisted mode always wins in run()).
      const resumeConfig = resumed.deploymentConfig
        ? {
            ...resumed.deploymentConfig,
            authorityMode: resumed.deploymentConfig.authorityMode || config.authorityMode
          }
        : config;
      if (resumed.deploymentConfig) {
        setConfig(resumeConfig);
        saveDraft(resumeConfig, address, chainId);
      }

      // Resume should continue execution from the first incomplete step.
      const validation = validateDeploymentConfig(resumeConfig);
      setResumeBlocked(resumed.status !== "completed" && validateFounderSetup(resumeConfig).length > 0);
      if (resumed.status !== "completed" && validation.isValid) {
        deployDebugLog("[DeployWizard]", "Starting run() from resumed session", {
          resumedSessionId: resumed.sessionId,
          resumedCommunityId: resumed.communityId
        });
        await run(resumeConfig, resumed);
        if (requestId !== resumeRequestIdRef.current) return;
      } else {
        deployDebugLog("[DeployWizard]", "Resume did not start run()", {
          reason: resumed.status === "completed" ? "session-already-completed" : "invalid-config",
          validationErrors: validation.errors
        });
      }
    } catch (error) {
      deployDebugLog("[DeployWizard]", "Resume handler failed", {
        error
      });
    } finally {
      if (requestId === resumeRequestIdRef.current) {
        setIsResuming(false);
      }
    }
  }

  async function handleStartDeploy() {
    // Cancel any in-flight resume result application before starting a new run.
    resumeRequestIdRef.current += 1;
    setIsResuming(false);
    await run(config);
  }

  function handleStartOver() {
    if (address && chainId && typeof window !== "undefined") {
      window.localStorage.removeItem(`${FORM_DRAFT_STORAGE_KEY}:${chainId}:${address.toLowerCase()}`);
    }
    setConfig((current) => ({
      ...createDefaultDeploymentConfig(),
      treasuryVault: address || current.treasuryVault || ""
    }));
    if (session?.sessionId) {
      clearAndStartOver(session.sessionId);
    }
  }

  if (!showFullScreen) {
    const communityId = session?.communityId;
    return (
      <section className="space-y-6">
        <p className="text-sm font-medium text-primary">{t.ready}</p>
        <div className="flex flex-wrap justify-end gap-3">
          <Link href="/" className="btn-cream cursor-pointer">
            {t.goHome}
          </Link>
          {typeof communityId === "number" ? (
            <Link
              href={`/communities/${communityId}`}
              className="btn-primary cursor-pointer"
            >
              {t.goCommunity}
            </Link>
          ) : null}
        </div>
      </section>
    );
  }

  if (status !== "connected") {
    return (
      <section className="space-y-4">
        <div className="mx-auto w-full max-w-xl">
          <OnboardingConnectStep fullScreen={false} />
        </div>
        <details className="mx-auto w-full max-w-xl rounded-xl border border-border bg-background/60 p-4">
          <summary className="cursor-pointer text-sm font-semibold">{t.flowIncludes}</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            <li>{t.flowItem1}</li>
            <li>{t.flowItem2}</li>
            <li>{t.flowItem3}</li>
          </ul>
        </details>
      </section>
    );
  }

  if (showHomeView) {
    return (
      <section className="flex flex-col items-center space-y-3 text-center">
        <p className="max-w-xl text-sm text-muted-foreground">
          {isLoadingMyCommunities
            ? t.checkingTitle
            : hasCommunities
              ? t.hasCommunities
              : t.noCommunities}
        </p>
        {communitiesReadError ? <p role="status" className="max-w-xl break-words text-sm text-muted-foreground">{communitiesReadError}</p> : null}
        <p className="max-w-xl text-sm font-medium text-primary">{t.connectedHint}</p>
        <button
          type="button"
          onClick={() => {
            setWizardClosed(false);
            setWizardExpanded(true);
          }}
          className="btn-primary cursor-pointer"
        >
          {t.createCommunity}
        </button>
      </section>
    );
  }

  const overlay = (
    <div
      className="fixed inset-0 z-[100] h-dvh w-screen flex flex-col overflow-y-auto bg-background bg-cover bg-center bg-no-repeat"
      style={{ backgroundImage: "url(/contact-bg.webp)" }}
    >
      <div
        data-testid="wizard-contrast-overlay"
        className="pointer-events-none fixed inset-0 bg-background/70"
        aria-hidden="true"
      />
      <div className="absolute right-4 top-4 z-10 flex items-center gap-3">
        {designMode ? (
          <span className="rounded-full bg-amber-200 px-3 py-1 text-xs font-medium text-amber-900">
            Modo diseño
          </span>
        ) : null}
        <WalletConnect showAddress />
      </div>
      <div className="relative mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-4 py-16 sm:px-6">
          <div className="flex flex-col items-center gap-6">
            <img
              src="/imagotipo-h.svg"
              alt="Shift DeSoc"
              className="h-16 w-auto sm:h-20"
            />
          </div>
          {isDeploying ? (
            <>
              <div className="space-y-4 text-center">
                <h2 className="text-2xl font-semibold">
                  {session?.status === "failed"
                    ? t.paused
                    : (session?.steps ?? []).some(
                        (s) => s.key === "VERIFY_DEPLOYMENT" && (s.status === "running" || s.status === "succeeded")
                      )
                      ? t.verification
                      : t.deploying}
                </h2>
                <p className="text-sm text-muted-foreground">
                  {session?.status === "failed"
                    ? t.failedBody
                    : (session?.steps ?? []).some(
                        (s) => s.key === "VERIFY_DEPLOYMENT" && (s.status === "running" || s.status === "succeeded")
                      )
                      ? t.verifyingBody
                      : t.deployingBody}
                </p>
                <RoleHistoryProgress />
                {session?.status === "failed" ? (
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      disabled={!canResume || isResuming}
                      onClick={() => void handleResume()}
                      className="btn-primary cursor-pointer"
                    >
                      {isResuming ? t.resuming : t.resume}
                    </button>
                  </div>
                ) : null}
                {resumeBlocked ? (
                  <p role="alert" className="text-sm text-destructive">{t.resumeBlockedConfig}</p>
                ) : null}
                {[error, resumeError].map((raw, index) => {
                  if (!raw) return null;
                  const described = describeDeployError(raw);
                  return (
                    <div key={index} className="space-y-2 text-sm text-destructive">
                      <p className="break-words">{t.errors[described.key].replace("{account}", described.account ?? "")}</p>
                      {described.detail ? (
                        <details className="text-xs text-muted-foreground">
                          <summary className="cursor-pointer">{t.errors.details}</summary>
                          <p className="mt-1 break-words">{described.detail}</p>
                          <button
                            type="button"
                            className="mt-1 underline"
                            onClick={() => void navigator.clipboard?.writeText(described.detail)}
                          >
                            {t.errors.copy}
                          </button>
                        </details>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              <div className="mt-8 flex w-full flex-col items-center gap-8">
                <DeployVerificationResults
                  results={verificationResults}
                  authorityMode={session?.deploymentConfig?.authorityMode}
                  isVerifying={
                    (session?.steps ?? []).some(
                      (s) => s.key === "VERIFY_DEPLOYMENT" && s.status === "running"
                    ) && verificationResults.length === 0
                  }
                />
                <DeployStepList
                  hasInitialization={hasInitialization(session?.deploymentConfig)} hasArbitrator={Boolean(session?.deploymentConfig?.commerceArbitrator?.trim())} hasInvestmentArbitrator={Boolean(session?.deploymentConfig?.investmentArbitrator?.trim())} hasWorkOffersArbitrator={Boolean(session?.deploymentConfig?.workOffersArbitrator?.trim())} founderAdmissions={countFounderAdmissions(session?.deploymentConfig, session?.deployerAddress as `0x${string}` | undefined)}
                  steps={session?.steps ?? []}
                  authorityMode={session?.deploymentConfig?.authorityMode}
                  safeTreasury={safeTreasury}
                  txUrl={(hash) => txExplorerUrl(chainId, hash)}
                />
                <button
                  type="button"
                  onClick={handleStartOver}
                  className="btn-cream cursor-pointer"
                >
                  {t.startOver}
                </button>
              </div>
            </>
          ) : isCompleted ? (
            <div className="mt-8 flex w-full flex-col items-center gap-8">
              <div className="space-y-4 text-center">
                <h2 className="text-2xl font-semibold">{t.verification}</h2>
                <p className="text-sm text-muted-foreground">{t.allChecksPassed}</p>
              </div>
              <DeployVerificationResults
                results={verificationResults}
                authorityMode={session?.deploymentConfig?.authorityMode}
              />
              <div className="space-y-4 text-center">
                <p className="text-lg font-medium text-primary">{t.ready}</p>
                <div className="flex flex-wrap justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => setCompletedDismissed(true)}
                    className="btn-cream cursor-pointer"
                  >
                    {t.done}
                  </button>
                  {typeof session?.communityId === "number" ? (
                    <button
                      type="button"
                      onClick={() => router.push(`/communities/${session.communityId}`)}
                      className="btn-primary cursor-pointer"
                    >
                      {t.goCommunity}
                    </button>
                  ) : null}
                </div>
              </div>
              <DeployStepList steps={session?.steps ?? []} authorityMode={session?.deploymentConfig?.authorityMode} hasInitialization={hasInitialization(session?.deploymentConfig)} hasArbitrator={Boolean(session?.deploymentConfig?.commerceArbitrator?.trim())} hasInvestmentArbitrator={Boolean(session?.deploymentConfig?.investmentArbitrator?.trim())} hasWorkOffersArbitrator={Boolean(session?.deploymentConfig?.workOffersArbitrator?.trim())} founderAdmissions={countFounderAdmissions(session?.deploymentConfig, session?.deployerAddress as `0x${string}` | undefined)} />
            </div>
          ) : (
            <>
              <div className="space-y-4">
                <h2 className="text-2xl font-semibold">{t.createTitle}</h2>
                <p className="text-sm text-muted-foreground">{t.createBody}</p>
                {showResume ? (
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="button"
                      disabled={!canResume || isResuming}
                      onClick={() => void handleResume()}
                      className="btn-cream cursor-pointer"
                    >
                      {isResuming ? t.resuming : t.resume}
                    </button>
                  </div>
                ) : null}
                {resumeBlocked ? (
                  <p role="alert" className="text-sm text-destructive">{t.resumeBlockedConfig}</p>
                ) : null}
                {[error, resumeError].map((raw, index) => {
                  if (!raw) return null;
                  const described = describeDeployError(raw);
                  return (
                    <div key={index} className="space-y-2 text-sm text-destructive">
                      <p className="break-words">{t.errors[described.key].replace("{account}", described.account ?? "")}</p>
                      {described.detail ? (
                        <details className="text-xs text-muted-foreground">
                          <summary className="cursor-pointer">{t.errors.details}</summary>
                          <p className="mt-1 break-words">{described.detail}</p>
                          <button
                            type="button"
                            className="mt-1 underline"
                            onClick={() => void navigator.clipboard?.writeText(described.detail)}
                          >
                            {t.errors.copy}
                          </button>
                        </details>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <DeployConfigSteps
                key={`${chainId}:${address?.toLowerCase() ?? ""}`}
                value={config}
                validationErrors={configValidation.errors}
                onChange={setConfig}
                onCreateCommunity={() => void handleStartDeploy()}
                isRunning={isRunning}
                preflight={preflight}
                runPreflight={runPreflight}
                connectedAddress={address}
                designMode={designMode}
                onDesignModeChange={setDesignMode}
                onExit={() => {
                  setWizardClosed(true);
                  setWizardExpanded(false);
                }}
              />
              <DeployStepList safeTreasury={safeTreasury} steps={session?.steps ?? []} authorityMode={session?.deploymentConfig?.authorityMode} hasInitialization={hasInitialization(session?.deploymentConfig)} hasArbitrator={Boolean(session?.deploymentConfig?.commerceArbitrator?.trim())} hasInvestmentArbitrator={Boolean(session?.deploymentConfig?.investmentArbitrator?.trim())} hasWorkOffersArbitrator={Boolean(session?.deploymentConfig?.workOffersArbitrator?.trim())} founderAdmissions={countFounderAdmissions(session?.deploymentConfig, session?.deployerAddress as `0x${string}` | undefined)} />
            </>
          )}
          {!isDeploying && !isCompleted && verificationResults.length > 0 ? (
            <DeployVerificationResults
                results={verificationResults}
                authorityMode={session?.deploymentConfig?.authorityMode}
              />
          ) : null}
      </div>
    </div>
  );

  if (!isClient) return null;
  return createPortal(overlay, document.body);
}
