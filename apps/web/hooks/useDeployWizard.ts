"use client";

import { useWriteContract } from "./useWriteContract";
import { accountNotInUse } from "../lib/i18n-write-surface";
import { getDefaultChainId } from "../lib/chains/registry";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount, useChainId } from "wagmi";

import {
  type CommunityDeploymentConfig,
  validateDeploymentConfig
} from "../lib/deploy/config";
import {
  type StepExecutionResult,
  type StepExecutor
} from "../lib/deploy/step-executor-types";
import { createFactoryDeployStepExecutor } from "../lib/deploy/factory-step-executor";
import {
  buildPreflightAssessment,
  estimateFunding,
  probeSharedInfra,
  type FundsEstimateInput
} from "../lib/deploy/preflight";
import {
  createMockStepExecutor,
  mockAuthorityHolders,
  mockReadVerificationSnapshot
} from "../lib/deploy/mock-step-executor";
import { readVerificationSnapshot as readVerificationSnapshotFromChain } from "../lib/deploy/onchain";
import {
  clearSessionsForDeployerChain,
  clearSession as clearSessionStore,
  findResumeCandidate,
  saveSession
} from "../lib/deploy/session-store";
import { deployDebugLog } from "../lib/deploy/debug-log";
import { useCachedPublicClient } from "./useCachedPublicClient";
import type {
  DeploymentWizardSession,
  PreflightAssessment,
  StepKey,
  VerificationCheckResult,
  VerificationSnapshot
} from "../lib/deploy/types";
import {
  applyAuthorityModeToSteps,
  createInitialSession,
  isCreatedState,
  nextRunnableStep,
  recordStepTx,
  transitionStep,
  WIZARD_STEP_ORDER
} from "../lib/deploy/wizard-machine";
import { verificationExpectations } from "../lib/deploy/initialization";
import { allVerificationChecksPassed, evaluateVerificationSnapshot } from "../lib/deploy/verification";

type AuthorityProbe = Parameters<typeof readVerificationSnapshotFromChain>[4];
type VerificationExpectations = Parameters<typeof readVerificationSnapshotFromChain>[5];

export type VerificationSnapshotReader = (
  communityId: number,
  chainId: number,
  deploymentAddresses?: DeploymentWizardSession["deploymentAddresses"],
  authorityProbe?: AuthorityProbe,
  expectations?: VerificationExpectations
) => Promise<VerificationSnapshot>;

export type UseDeployWizardOptions = {
  supportedChainIds?: number[];
  estimateInput?: Partial<FundsEstimateInput>;
  stepExecutor?: StepExecutor;
  readVerificationSnapshot?: VerificationSnapshotReader;
  /** When true, bypasses preflight blocking and uses mock executor for design/demo flow. */
  designMode?: boolean;
};

const DEPLOY_LOG_PREFIX = "[DeployWizard]";

function isSessionCompatibleWithCurrentWizard(session: DeploymentWizardSession): boolean {
  if (!Array.isArray(session.steps) || session.steps.length !== WIZARD_STEP_ORDER.length) {
    return false;
  }
  return session.steps.every((step, index) => step.key === WIZARD_STEP_ORDER[index]);
}

function log(message: string, meta?: unknown): void {
  deployDebugLog(DEPLOY_LOG_PREFIX, message, meta);
}

export function useDeployWizard(options: UseDeployWizardOptions = {}) {
  // A new array on every call would give runPreflight a new identity, so memoize it.
  const supportedChainIds = useMemo(() => options.supportedChainIds ?? [getDefaultChainId()], [options.supportedChainIds]);
  const estimateInput = options.estimateInput;
  const designMode = options.designMode ?? false;
  const { status, address, chainId: walletChainId } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const chainId = useChainId();
  // Network the wallet is really on. `useChainId()` is the app config chain and never reflects the wallet:
  // Rabby connects on Ethereum by default, so deploying with it needs the wallet chain, not the config chain.
  const effectiveWalletChainId = walletChainId ?? chainId;
  const cachedPublicClient = useCachedPublicClient();
  const publicClient = cachedPublicClient.raw;

  const [session, setSession] = useState<DeploymentWizardSession | null>(null);
  const [preflight, setPreflight] = useState<PreflightAssessment | null>(null);
  const [verificationResults, setVerificationResults] = useState<VerificationCheckResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const lastAutoPreflightKey = useRef<string | null>(null);
  const runInFlightRef = useRef(false);
  const skipHydrationRef = useRef(false);

  const createSession = useCallback(() => {
    if (!address) return null;
    const initial = createInitialSession(address, chainId);
    log("Created deployment session", {
      sessionId: initial.sessionId,
      deployerAddress: initial.deployerAddress,
      chainId: initial.chainId
    });
    setSession(initial);
    saveSession(initial);
    return initial;
  }, [address, chainId]);

  const runPreflight = useCallback(async (resuming?: DeploymentWizardSession) => {
    if (!publicClient) {
      log("Skipping preflight: publicClient not available yet");
      return null;
    }

    log("Starting preflight", {
      chainId,
      connectedAddress: address,
      status,
      supportedChainIds
    });

    const connected = status === "connected" && Boolean(address);
    const sharedInfra = await probeSharedInfra(publicClient, chainId);
    const currentBalanceWei = connected && address ? await cachedPublicClient.getBalance({ address }) : 0n;
    const funding = estimateFunding({
      estimatedTxCount: estimateInput?.estimatedTxCount ?? 20,
      estimatedGasPerTx: estimateInput?.estimatedGasPerTx ?? 250000n,
      maxFeePerGasWei: estimateInput?.maxFeePerGasWei ?? 2_000_000_000n,
      currentBalanceWei,
      bufferMultiplierBps: estimateInput?.bufferMultiplierBps ?? 12500
    });

    const assessment = buildPreflightAssessment({
      walletConnected: connected,
      connectedAddress: address,
      chainId: effectiveWalletChainId,
      supportedChainIds,
      sharedInfra,
      funding,
      stackDeployed: resuming?.steps.some((step) => step.key === "DEPLOY_STACK" && step.status === "succeeded")
    });

    setPreflight(assessment);
    log("Preflight completed", {
      walletConnected: assessment.walletConnected,
      supportedNetwork: assessment.supportedNetwork,
      sharedInfraUsable: assessment.sharedInfra.isUsable,
      fundsSufficient: assessment.funding.isSufficient,
      blockingReasons: assessment.blockingReasons
    });
    return assessment;
  }, [address, cachedPublicClient, chainId, effectiveWalletChainId, estimateInput, publicClient, status, supportedChainIds]);

  useEffect(() => {
    if (!publicClient) return;

    const key = `${chainId}:${effectiveWalletChainId}:${status}:${address ?? ""}`;
    if (lastAutoPreflightKey.current === key) return;
    lastAutoPreflightKey.current = key;

    log("Running auto preflight check", {
      chainId,
      connectedAddress: address,
      status
    });
    void runPreflight();
  }, [address, chainId, effectiveWalletChainId, publicClient, runPreflight, status]);

  const runVerification = useCallback(
    async (activeSession: DeploymentWizardSession) => {
      if (!activeSession.communityId) return [];
      if (!publicClient && !options.designMode) {
        log("Skipping verification: publicClient not available");
        return [];
      }

      log("Starting verification checks", {
        communityId: activeSession.communityId,
        chainId
      });

      const authorityMode = activeSession.deploymentConfig?.authorityMode || undefined;
      const authorityProbe: AuthorityProbe | undefined = authorityMode
        ? {
            deployer: activeSession.deployerAddress,
            bootstrapCoordinator: (activeSession.bootstrapCoordinator ||
              process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR ||
              undefined) as `0x${string}` | undefined
          }
        : undefined;
      const reader =
        options.readVerificationSnapshot ??
        (options.designMode
          ? async (communityId: number, currentChainId: number) => ({
              ...(await mockReadVerificationSnapshot(communityId, currentChainId)),
              ...(authorityMode ? { authority: mockAuthorityHolders(authorityMode) } : {})
            })
          : async (
            communityId: number,
            currentChainId: number,
            deploymentAddresses?: DeploymentWizardSession["deploymentAddresses"],
            probe?: AuthorityProbe,
            expectations?: VerificationExpectations
          ) =>
              readVerificationSnapshotFromChain(
                publicClient!,
                currentChainId,
                communityId,
                deploymentAddresses,
                probe,
                expectations
              ));
      const snapshot = await reader(
        activeSession.communityId,
        chainId,
        activeSession.deploymentAddresses,
        authorityProbe,
        verificationExpectations(activeSession.deploymentConfig, activeSession.deployerAddress)
      );
      const results = evaluateVerificationSnapshot(snapshot, authorityMode);
      setVerificationResults(results);
      log("Verification checks completed", {
        totalChecks: results.length,
        passedChecks: results.filter((result) => result.passed).length,
        failedKeys: results.filter((result) => !result.passed).map((result) => result.key)
      });
      return results;
    },
    [chainId, options, publicClient]
  );

  const run = useCallback(async (formConfig: CommunityDeploymentConfig, resumeSession?: DeploymentWizardSession) => {
    if (runInFlightRef.current) {
      setError("A deployment run is already in progress. Wait for it to finish.");
      log("Start deploy ignored: run already in progress");
      return;
    }

    // A resumed compatible session keeps the authority mode it started with; the form cannot change it.
    const persistedMode =
      resumeSession && isSessionCompatibleWithCurrentWizard(resumeSession)
        ? resumeSession.deploymentConfig?.authorityMode
        : undefined;
    const config: CommunityDeploymentConfig = persistedMode
      ? { ...formConfig, authorityMode: persistedMode }
      : formConfig;

    runInFlightRef.current = true;
    setIsRunning(true);
    setError(null);
    try {
      if (!resumeSession) {
        // A manual Start deploy is always a fresh attempt from PRECHECKS.
        setVerificationResults([]);
      }
      log("Start deploy requested", {
        chainId,
        hasCustomExecutor: Boolean(options.stepExecutor),
        communityName: config.communityName
      });

      const validation = validateDeploymentConfig(config);
      if (!validation.isValid) {
        log("Deployment config validation failed", {
          errors: validation.errors
        });
        setError("Complete required deployment configuration before starting deployment.");
        return;
      }

      log("Deployment config validation passed");

      const canResumeProvidedSession = Boolean(
        resumeSession && isSessionCompatibleWithCurrentWizard(resumeSession)
      );
      if (resumeSession && !canResumeProvidedSession) {
        log("Ignoring incompatible resume session and starting from PRECHECKS", {
          resumeSessionId: resumeSession.sessionId,
          resumeChainId: resumeSession.chainId,
          stepKeys: resumeSession.steps.map((step) => step.key)
        });
      }

      const initial = canResumeProvidedSession ? resumeSession! : createSession();
      if (!initial) {
        log("Stopping deploy: no connected wallet session available");
        setError("Connect wallet to start deployment.");
        return;
      }
      // The account that started the run becomes the admin of what it creates: only that one goes on, and every
      // transaction names it, whatever account the wallet has selected meanwhile (SHI-353).
      const account = initial.deployerAddress;
      if (address?.toLowerCase() !== account.toLowerCase()) {
        log("Stopping deploy: the session belongs to another account", { account, connectedAddress: address });
        setError(accountNotInUse(account));
        return;
      }
      let active: DeploymentWizardSession = {
        ...initial,
        deploymentConfig: { ...config },
        bootstrapCoordinator: (initial.bootstrapCoordinator ||
          process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR ||
          undefined) as `0x${string}` | undefined,
        steps: applyAuthorityModeToSteps(initial.steps, config.authorityMode),
        status: "in-progress",
        updatedAt: new Date().toISOString()
      };
      setSession(active);
      saveSession(active);
      log("Session set before preflight so deployment screen shows immediately");

      const assessment = await runPreflight(active);
      if (!assessment) {
        log("Stopping deploy: preflight did not return an assessment");
        return;
      }

      if (assessment.blockingReasons.length > 0 && !designMode) {
        log("Stopping deploy: preflight is blocked", {
          blockingReasons: assessment.blockingReasons
        });
        const blocked: DeploymentWizardSession = {
          ...active,
          status: "preflight-blocked",
          updatedAt: new Date().toISOString()
        };
        setSession(blocked);
        saveSession(blocked);
        return;
      }
      if (designMode && assessment.blockingReasons.length > 0) {
        log("Design mode: bypassing preflight blocking", {
          blockingReasons: assessment.blockingReasons
        });
      }

      if (!publicClient) {
        setError("Public client unavailable. Reconnect wallet and retry.");
        return;
      }

      const execute =
        options.stepExecutor ??
        (designMode
          ? createMockStepExecutor()
          : createFactoryDeployStepExecutor({
              publicClient,
              writeContractAsync: (args) => writeContractAsync({ ...args, account } as any),
              connectedAddress: account
            }));
      log("Executor selected", {
        mode: options.stepExecutor ? "custom" : "default"
      });

      let nextStep = nextRunnableStep(active.steps);
      while (nextStep) {
      const runningStep = nextStep;
      try {
        log("Step starting", {
          step: runningStep,
          sessionId: active.sessionId
        });
        active = {
          ...active,
          status: "in-progress",
          steps: transitionStep(active.steps, runningStep, "running"),
          updatedAt: new Date().toISOString()
        };
        setSession(active);
        saveSession(active);

        const result = await execute(runningStep, active, {
          config,
          chainId,
          preflight: assessment,
          onTxSent: (txHash) => {
            active = { ...active, preparationTx: txHash, updatedAt: new Date().toISOString() };
            setSession(active);
            saveSession(active);
          },
          onTxConfirmed: (txHash) => {
            log("Recording tx hash", { step: runningStep, txHash });
            active = {
              ...active,
              steps: recordStepTx(active.steps, runningStep, txHash),
              updatedAt: new Date().toISOString()
            };
            setSession(active);
            saveSession(active);
          },
          onDeploymentAddresses: (addresses) => {
            active = {
              ...active,
              deploymentAddresses: {
                ...(active.deploymentAddresses ?? {}),
                ...addresses
              } as any,
              updatedAt: new Date().toISOString()
            };
            setSession(active);
            saveSession(active);
          }
        });
        log("Step execution returned", {
          step: runningStep,
          txHashes: result.txHashes ?? [],
          communityId: result.communityId
        });
        const txHashes = result.txHashes ?? [];
        for (let i = 0; i < txHashes.length; i++) {
          const txHash = txHashes[i];
          const alreadyRecorded = active.steps.some(
            (step) => step.key === runningStep && step.txHashes.includes(txHash)
          );
          if (alreadyRecorded) continue;
          log("Recording tx hash", { step: runningStep, txHash });
          active = {
            ...active,
            steps: recordStepTx(active.steps, runningStep, txHash)
          };
          if (designMode && i < txHashes.length - 1) {
            setSession(active);
            saveSession(active);
            await new Promise((r) => setTimeout(r, 400));
          }
        }
        if (typeof result.communityId === "number") {
          active = {
            ...active,
            communityId: result.communityId,
            targetType: "registered"
          };
        }

        if (result.deploymentAddresses) {
          // Merge, never replace: earlier steps (Safe, helper, guard) published addresses this result does not carry.
          active = {
            ...active,
            deploymentAddresses: { ...(active.deploymentAddresses ?? {}), ...result.deploymentAddresses }
          };
        }

        const nextStatus =
          runningStep === "VERIFY_DEPLOYMENT"
            ? allVerificationChecksPassed(await runVerification(active))
              ? "succeeded"
              : "failed"
            : "succeeded";

        log("Step status resolved", {
          step: runningStep,
          status: nextStatus
        });

        active = {
          ...active,
          steps: transitionStep(active.steps, runningStep, nextStatus),
          status: nextStatus === "failed" ? "failed" : active.status,
          updatedAt: new Date().toISOString()
        };

        if (nextStatus === "failed") {
          log("Stopping deploy: step failed", {
            step: runningStep
          });
          setSession(active);
          saveSession(active);
          return;
        }

        nextStep = nextRunnableStep(active.steps);
        log("Next runnable step evaluated", {
          nextStep
        });
      } catch (err) {
        const rawMessage = err instanceof Error ? err.message : "Unknown deployment error";
        const message =
          /timed out|timeout/i.test(rawMessage)
            ? "Transaction took too long to confirm. The transaction may still be pending on-chain. Use Resume to continue once it confirms."
            : rawMessage;
        deployDebugLog(DEPLOY_LOG_PREFIX, "Step execution threw", {
          step: runningStep,
          message: rawMessage,
          error: err
        });
        active = {
          ...active,
          status: "failed",
          steps: transitionStep(active.steps, runningStep, "failed", {
            failureReason: message,
            nextActionHint: "Fix the issue and use Resume deploy."
          }),
          lastError: { code: "STEP_FAILURE", message, stepKey: runningStep },
          updatedAt: new Date().toISOString()
        };
        setError(message);
        setSession(active);
        saveSession(active);
        return;
      }
      }

      const completed: DeploymentWizardSession = {
        ...active,
        status: isCreatedState(active) ? "completed" : "failed",
        updatedAt: new Date().toISOString()
      };
      log("Deploy flow finished", {
        finalStatus: completed.status,
        communityId: completed.communityId,
        sessionId: completed.sessionId
      });
      setSession(completed);
      saveSession(completed);
    } finally {
      runInFlightRef.current = false;
      setIsRunning(false);
    }
  }, [address, chainId, createSession, options, publicClient, runPreflight, runVerification, writeContractAsync]);

  const resumeCandidate = useMemo(() => {
    if (!address) return null;
    return findResumeCandidate(address, chainId);
  }, [address, chainId]);

  useEffect(() => {
    if (skipHydrationRef.current) {
      skipHydrationRef.current = false;
      return;
    }
    if (!session && resumeCandidate && isSessionCompatibleWithCurrentWizard(resumeCandidate)) {
      log("Hydrating session from resume candidate (returned from wallet or page reload)", {
        sessionId: resumeCandidate.sessionId,
        communityId: resumeCandidate.communityId,
        status: resumeCandidate.status
      });
      setSession(resumeCandidate);
    } else if (!session && resumeCandidate) {
      log("Skipping incompatible resume candidate from storage", {
        sessionId: resumeCandidate.sessionId,
        stepKeys: resumeCandidate.steps.map((step) => step.key)
      });
    }
  }, [resumeCandidate, session]);

  const clearAndStartOver = useCallback((sessionId: string) => {
    clearSessionStore(sessionId);
    if (address) {
      clearSessionsForDeployerChain(address, chainId);
    }
    skipHydrationRef.current = true;
    setError(null);
    setPreflight(null);
    setVerificationResults([]);
    setSession(null);
  }, [address, chainId]);

  return {
    session,
    preflight,
    verificationResults,
    resumeCandidate,
    error,
    isRunning,
    walletChainId: effectiveWalletChainId,
    runPreflight,
    run,
    setSession,
    clearAndStartOver
  };
}
