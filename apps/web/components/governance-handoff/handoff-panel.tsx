"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseUnits } from "viem";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import { useWriteContract } from "../../hooks/useWriteContract";
import { useOptionalApiBaseUrl } from "../../app/providers";
import { readCommunityCreator } from "../../lib/community-overview/community-creator";
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { readHandoffState, runHandoffStep, verifyGovernanceHandoff, type HandoffReadContext } from "../../lib/governance-handoff/chain";
import {
  HANDOFF_CONFIRMATION_PHRASE,
  buildHandoffSteps,
  evaluatePreconditions,
  getHandoffPhase,
  isConfirmationValid,
  type ArbitratorKind,
  type HandoffChainState,
  type HandoffStep,
  type HandoffStepId,
} from "../../lib/governance-handoff/plan";
import { getGovernanceHandoffI18n } from "../../lib/i18n-governance-handoff";
import { RoleHistoryProgress } from "../home/role-history-progress";
import { Button } from "../ui/button";
import { ModuleReadNotice } from "../ui/module-read-notice";

type StepStatus = "pending" | "running" | "done" | "failed";

function parseMint(input: string): bigint | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  try {
    const value = parseUnits(trimmed, 18);
    return value > 0n ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * SHI-304: staged Admin-managed -> Governance-managed handoff. Shows the preconditions, refuses while any fails, asks for a
 * typed confirmation (irreversible) and runs each remaining step as its own simulated wallet transaction.
 */
export function HandoffPanel({ communityId }: { communityId: number }) {
  const t = getGovernanceHandoffI18n();
  const chainId = useChainId();
  const account = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const apiBaseUrl = useOptionalApiBaseUrl();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules, isLoading: modulesLoading } = modulesRead;

  // The snapshot is bound to the chain/community/wallet it was read for; anything else is discarded.
  const [loaded, setLoaded] = useState<{ key: string; state: HandoffChainState } | null>(null);
  const [loadError, setLoadError] = useState<{ key: string; message: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [mintInput, setMintInput] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [acceptNoWorkOffers, setAcceptNoWorkOffers] = useState(false);
  const [acceptedArbitrators, setAcceptedArbitrators] = useState<readonly ArbitratorKind[]>([]);
  const [running, setRunning] = useState(false);
  const [queue, setQueue] = useState<HandoffStep[]>([]);
  const [statuses, setStatuses] = useState<Partial<Record<HandoffStepId, StepStatus>>>({});
  const [txHashes, setTxHashes] = useState<string[]>([]);
  const [runError, setRunError] = useState<string | null>(null);
  const [verification, setVerification] = useState<{ kind: "ok" | "failed" | "error" | "pending"; detail?: string[] } | null>(null);

  const wallet = account.address as `0x${string}` | undefined;
  const contextKey = `${chainId}:${communityId}:${wallet?.toLowerCase() ?? ""}`;
  const keyRef = useRef(contextKey);
  keyRef.current = contextKey;
  const loadSeq = useRef(0);
  // Identifies the run allowed to send: bumped on unmount and on any context change, checked before every submission.
  const runToken = useRef(0);
  useEffect(
    () => () => {
      runToken.current += 1;
    },
    [],
  );
  // `modules` may be a fresh object on every render: key the context on its addresses so reads are not restarted needlessly.
  const modulesKey = modules ? Object.values(modules).join(",") : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stableModules = useMemo(() => modules, [modulesKey]);
  const readContext = useMemo<Omit<HandoffReadContext, "formerAdmin"> | null>(
    () => (wallet && stableModules ? { chainId, communityId, wallet, modules: stableModules } : null),
    [wallet, stableModules, chainId, communityId],
  );

  const reload = useCallback(async (): Promise<HandoffChainState | null> => {
    if (!publicClient || !readContext) return null;
    const key = contextKey;
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      // The original admin is the community creator (indexer projection); unknown stays unknown and fails closed downstream.
      const formerAdmin = await readCommunityCreator(apiBaseUrl, communityId, chainId);
      const fresh = await readHandoffState(publicClient as never, { ...readContext, formerAdmin });
      if (seq !== loadSeq.current || key !== keyRef.current) return null; // late response for a stale context
      setLoaded({ key, state: fresh });
      return fresh;
    } catch (error) {
      if (seq === loadSeq.current && key === keyRef.current) {
        setLoadError({ key, message: error instanceof Error ? error.message : String(error) });
      }
      return null;
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [publicClient, readContext, contextKey, apiBaseUrl, communityId, chainId]);

  // A new chain, community or wallet invalidates everything typed or queued for the previous one.
  useEffect(() => {
    runToken.current += 1;
    setConfirmation("");
    setMintInput("");
    setAcceptNoWorkOffers(false);
    setAcceptedArbitrators([]);
    setQueue([]);
    setStatuses({});
    setTxHashes([]);
    setRunError(null);
    setVerification(null);
    setLoaded(null);
    setLoadError(null);
  }, [contextKey]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const state = loaded && loaded.key === contextKey ? loaded.state : null;
  const readFailed = loadError && loadError.key === contextKey ? loadError.message : null;

  const mintAmount = parseMint(mintInput);
  const unsetArbitrators = state?.unsetArbitrators ?? [];
  const needsMint = state ? state.totalSupply === 0n : false;
  const options = { mintAmount: needsMint ? mintAmount : undefined, acceptNoWorkOffers, acceptedArbitrators };
  const preconditions = state ? evaluatePreconditions(state, options) : null;
  const plannedSteps = state ? buildHandoffSteps(state, options) : [];
  const phase = state ? getHandoffPhase(state) : null;
  const confirmed = isConfirmationValid(confirmation);
  const canStart = Boolean(state && !loading && !readFailed && preconditions?.canStart && plannedSteps.length > 0 && confirmed && !running);

  const preconditionLabel = (id: string): string => {
    if (id.startsWith("wiring:")) return t.preconditions.wiring;
    return (t.preconditions as Record<string, string>)[id] ?? id;
  };

  async function start() {
    if (!canStart || !publicClient || !wallet || !readContext) return;
    const startKey = contextKey;
    const token = ++runToken.current;
    const isCurrent = () => runToken.current === token && keyRef.current === startKey;
    setRunning(true);
    setRunError(null);
    setVerification(null);
    // The queue is built from a fresh read, never from what was on screen: a confirmed mint or a granted role is never replayed.
    const fresh = await reload();
    if (!fresh || !isCurrent()) {
      setRunning(false);
      return;
    }
    const freshOptions = { mintAmount: fresh.totalSupply === 0n ? mintAmount : undefined, acceptNoWorkOffers, acceptedArbitrators };
    if (!evaluatePreconditions(fresh, freshOptions).canStart) {
      setRunning(false);
      return;
    }
    const steps = buildHandoffSteps(fresh, freshOptions);
    if (steps.length === 0) {
      setRunning(false);
      return;
    }
    setQueue(steps);
    setStatuses(Object.fromEntries(steps.map((s) => [s.id, "pending"])) as Partial<Record<HandoffStepId, StepStatus>>);
    setTxHashes([]);
    for (const step of steps) {
      // Every step is sent by the wallet and community that started the run: a switch aborts it.
      if (!isCurrent()) {
        setRunError(t.contextChanged);
        setRunning(false);
        return;
      }
      setStatuses((prev) => ({ ...prev, [step.id]: "running" }));
      try {
        const hashes = await runHandoffStep(step, { publicClient: publicClient as never, wallet, writeContractAsync: writeContractAsync as never, chainId, isCurrent });
        setTxHashes((prev) => [...prev, ...hashes]);
        setStatuses((prev) => ({ ...prev, [step.id]: "done" }));
      } catch (error) {
        setStatuses((prev) => ({ ...prev, [step.id]: "failed" }));
        setRunError(error instanceof Error ? error.message : String(error));
        // Stay "running" until the chain was re-read, so a quick retry cannot use a stale plan.
        await reload();
        setRunning(false);
        return;
      }
    }
    setVerification({ kind: "pending" });
    try {
      const result = await verifyGovernanceHandoff(publicClient as never, { ...readContext, formerAdmin: fresh.formerAdmin ?? null });
      if (!isCurrent()) return;
      setVerification(
        result.passed
          ? { kind: "ok", detail: result.warnings }
          : { kind: "failed", detail: result.failed.map((c) => c.failureReason ?? c.label) },
      );
    } catch (error) {
      setVerification({ kind: "error", detail: [error instanceof Error ? error.message : String(error)] });
    } finally {
      setRunning(false);
      void reload();
    }
  }

  if (!wallet) return <p>{t.walletDisconnected}</p>;
  if (!modules && (modulesRead.isError || modulesRead.isUnavailable)) return <ModuleReadNotice read={modulesRead} />;
  if (!modulesLoading && !modules) return <p role="alert">{t.moduleMissing}</p>;

  const stepsToShow = queue.length > 0 ? queue : plannedSteps;
  const resumed = phase === "in_progress" || Object.values(statuses).includes("failed");

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t.subtitle}</p>
      <p role="note" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
        {t.irreversible}
      </p>
      {loading && !state ? <p>{t.loading}</p> : null}
      <RoleHistoryProgress />
      {readFailed ? (
        <p role="alert">
          {t.loadFailed} {readFailed}
        </p>
      ) : null}

      {state ? (
        <>
          <section className="card-tight space-y-2">
            <h2 className="text-lg font-semibold">{t.phaseTitle}</h2>
            <p data-testid="handoff-phase">{t.phase[phase ?? "unknown"]}</p>
          </section>

          {needsMint ? (
            <section className="card-tight space-y-2">
              <h2 className="text-lg font-semibold">{t.mintTitle}</h2>
              <p className="text-sm">{t.mintHint}</p>
              <label className="block space-y-1 text-sm">
                <span className="font-medium">{t.mintAmountLabel}</span>
                <input
                  className="w-full rounded-md border px-2 py-1"
                  inputMode="decimal"
                  value={mintInput}
                  onChange={(e) => setMintInput(e.target.value)}
                  disabled={running}
                />
              </label>
              {mintInput.trim() && !mintAmount ? <p role="alert" className="text-sm text-red-700">{t.mintAmountInvalid}</p> : null}
            </section>
          ) : null}

          <section className="card-tight space-y-2">
            <h2 className="text-lg font-semibold">{t.preconditionsTitle}</h2>
            <ul className="space-y-1 text-sm">
              {preconditions?.items.map((item) => (
                <li key={item.id} data-testid="precondition" data-status={item.status}>
                  <span className="font-medium">{t.status[item.status]}</span> · {preconditionLabel(item.id)}
                  {item.detail ? <span className={`block text-xs ${item.status === "pass" ? "text-amber-800" : "text-red-700"}`}>{item.detail}</span> : null}
                </li>
              ))}
            </ul>
            {phase !== "governance_managed"
              ? (
                  [
                    ["workOffersUnverified", acceptNoWorkOffers, setAcceptNoWorkOffers, t.acceptNoWorkOffers],
                    [
                      "arbitratorUnset:",
                      unsetArbitrators.every((kind) => acceptedArbitrators.includes(kind)),
                      (accepted: boolean) => setAcceptedArbitrators(accepted ? unsetArbitrators : []),
                      t.acceptNoArbitrators,
                    ],
                  ] as const
                )
                  .filter(([id]) => preconditions?.items.some((item) => item.id.startsWith(id)))
                  .map(([id, accepted, setAccepted, label]) => (
                    <label key={id} className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={accepted}
                        onChange={(e) => setAccepted(e.target.checked)}
                        disabled={running}
                      />
                      <span>{label}</span>
                    </label>
                  ))
              : null}
          </section>

          <section className="card-tight space-y-2">
            <h2 className="text-lg font-semibold">{t.stepsTitle}</h2>
            {stepsToShow.length === 0 ? (
              <p className="text-sm">{t.noSteps}</p>
            ) : (
              <ol className="list-decimal space-y-1 pl-5 text-sm">
                {stepsToShow.map((step) => (
                  <li key={step.id} data-testid="handoff-step" data-status={statuses[step.id] ?? "pending"}>
                    {t.steps[step.id]} — <span>{t.stepStatus[statuses[step.id] ?? "pending"]}</span>
                  </li>
                ))}
              </ol>
            )}
            {txHashes.map((hash) => (
              <p key={hash} className="font-mono text-xs break-all">
                {t.txSent} {hash}
              </p>
            ))}
            {runError ? (
              <p role="alert" className="text-sm text-red-700">
                {t.stepFailed} {runError}
              </p>
            ) : null}
          </section>

          <section className="card-tight space-y-3">
            <h2 className="text-lg font-semibold">{t.confirmTitle}</h2>
            <label className="block space-y-1 text-sm">
              <span>
                {t.confirmLabel} <code>{HANDOFF_CONFIRMATION_PHRASE}</code>
              </span>
              <input
                className="w-full rounded-md border px-2 py-1 font-mono"
                value={confirmation}
                onChange={(e) => setConfirmation(e.target.value)}
                disabled={running}
                autoComplete="off"
              />
            </label>
            {confirmation && !confirmed ? <p className="text-xs text-red-700">{t.confirmInvalid}</p> : null}
            {!preconditions?.canStart ? <p className="text-xs">{t.refused}</p> : null}
            <div className="flex gap-2">
              <Button type="button" disabled={!canStart} onClick={() => void start()}>
                {running ? t.running : resumed ? t.resume : t.start}
              </Button>
              <button type="button" className="btn-ghost" disabled={running || loading} onClick={() => void reload()}>
                {t.reload}
              </button>
            </div>
          </section>

          {verification ? (
            <section className="card-tight space-y-1" role="status">
              {verification.kind === "pending" ? <p>{t.verifying}</p> : null}
              {verification.kind === "ok" && !verification.detail?.length ? (
                <p>{state.workOffers?.status === "absent" ? t.verifiedOkNoWorkOffers : t.verifiedOk}</p>
              ) : null}
              {verification.kind === "ok" && verification.detail?.length ? (
                <div className="text-sm text-amber-900">
                  <p>{t.verifiedWithWarnings}</p>
                  <ul className="list-disc pl-5">
                    {[...verification.detail, ...(state.workOffers?.status === "absent" ? [t.preconditions.workOffersUnverified] : [])].map((d) => <li key={d}>{d}</li>)}
                  </ul>
                </div>
              ) : null}
              {verification.kind === "failed" ? (
                <div role="alert">
                  <p>{t.verifiedFailed}</p>
                  <ul className="list-disc pl-5 text-sm">{verification.detail?.map((d) => <li key={d}>{d}</li>)}</ul>
                </div>
              ) : null}
              {verification.kind === "error" ? <p role="alert">{t.verifyError} {verification.detail?.[0]}</p> : null}
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
