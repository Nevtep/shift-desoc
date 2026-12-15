"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseUnits } from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { readHandoffState, runHandoffStep, verifyGovernanceHandoff, type HandoffReadContext } from "../../lib/governance-handoff/chain";
import {
  HANDOFF_CONFIRMATION_PHRASE,
  buildHandoffSteps,
  evaluatePreconditions,
  getHandoffPhase,
  isConfirmationValid,
  type HandoffChainState,
  type HandoffStep,
  type HandoffStepId,
} from "../../lib/governance-handoff/plan";
import { getGovernanceHandoffI18n } from "../../lib/i18n-governance-handoff";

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
  const { modules, isLoading: modulesLoading } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });

  const [state, setState] = useState<HandoffChainState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [mintInput, setMintInput] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [running, setRunning] = useState(false);
  const [queue, setQueue] = useState<HandoffStep[]>([]);
  const [statuses, setStatuses] = useState<Partial<Record<HandoffStepId, StepStatus>>>({});
  const [txHashes, setTxHashes] = useState<string[]>([]);
  const [runError, setRunError] = useState<string | null>(null);
  const [verification, setVerification] = useState<{ kind: "ok" | "failed" | "error" | "pending"; detail?: string[] } | null>(null);

  const wallet = account.address as `0x${string}` | undefined;
  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const readContext = useMemo<HandoffReadContext | null>(
    () => (wallet && modules ? { chainId, communityId, wallet, modules } : null),
    [wallet, modules, chainId, communityId],
  );

  const reload = useCallback(async () => {
    if (!publicClient || !readContext) return;
    setLoading(true);
    setLoadError(null);
    try {
      setState(await readHandoffState(publicClient as never, readContext));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [publicClient, readContext]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const mintAmount = parseMint(mintInput);
  const needsMint = state ? state.totalSupply === 0n : false;
  const options = { mintAmount: needsMint ? mintAmount : undefined };
  const preconditions = state ? evaluatePreconditions(state, options) : null;
  const plannedSteps = state ? buildHandoffSteps(state, options) : [];
  const phase = state ? getHandoffPhase(state) : null;
  const confirmed = isConfirmationValid(confirmation);
  const canStart = Boolean(preconditions?.canStart && plannedSteps.length > 0 && confirmed && !running);

  const preconditionLabel = (id: string): string => {
    if (id.startsWith("wiring:")) return t.preconditions.wiring;
    return (t.preconditions as Record<string, string>)[id] ?? id;
  };

  async function start() {
    if (!canStart || !publicClient || !wallet || !readContext) return;
    const steps = plannedSteps;
    setQueue(steps);
    setStatuses(Object.fromEntries(steps.map((s) => [s.id, "pending"])) as Partial<Record<HandoffStepId, StepStatus>>);
    setTxHashes([]);
    setRunError(null);
    setVerification(null);
    setRunning(true);
    const startedWith = wallet.toLowerCase();
    for (const step of steps) {
      // Every step is sent by the wallet that started the run: a switched account aborts it.
      if (walletRef.current?.toLowerCase() !== startedWith) {
        setRunError(t.walletChanged);
        setRunning(false);
        void reload();
        return;
      }
      setStatuses((prev) => ({ ...prev, [step.id]: "running" }));
      try {
        const hashes = await runHandoffStep(step, { publicClient: publicClient as never, wallet, writeContractAsync: writeContractAsync as never });
        setTxHashes((prev) => [...prev, ...hashes]);
        setStatuses((prev) => ({ ...prev, [step.id]: "done" }));
      } catch (error) {
        setStatuses((prev) => ({ ...prev, [step.id]: "failed" }));
        setRunError(error instanceof Error ? error.message : String(error));
        setRunning(false);
        void reload();
        return;
      }
    }
    setVerification({ kind: "pending" });
    try {
      const result = await verifyGovernanceHandoff(publicClient as never, readContext);
      setVerification(
        result.passed
          ? { kind: "ok" }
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
      {loadError ? (
        <p role="alert">
          {t.loadFailed} {loadError}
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
                  {item.detail ? <span className="block text-xs text-red-700">{item.detail}</span> : null}
                </li>
              ))}
            </ul>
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
              <button type="button" className="btn-primary" disabled={!canStart} onClick={() => void start()}>
                {running ? t.running : resumed ? t.resume : t.start}
              </button>
              <button type="button" className="btn-ghost" disabled={running || loading} onClick={() => void reload()}>
                {t.reload}
              </button>
            </div>
          </section>

          {verification ? (
            <section className="card-tight space-y-1" role="status">
              {verification.kind === "pending" ? <p>{t.verifying}</p> : null}
              {verification.kind === "ok" ? <p>{t.verifiedOk}</p> : null}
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
