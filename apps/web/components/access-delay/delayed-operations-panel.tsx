"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isAddress } from "viem";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import { useWriteContract } from "../../hooks/useWriteContract";
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { classifyOperation, loadPendingOperations, lookupOperation, parseScheduleInput, type PendingOperation } from "../../lib/access-delay/operations";
import { SHIFT_ACCESS_MANAGER_ABI } from "../../lib/deploy/compiled-abis";
import { sendSimulatedCall } from "../../lib/governance-handoff/chain";
import { getAccessDelayI18n } from "../../lib/i18n-access-delay";
import { describeChainEventsFailure } from "../../lib/i18n-chain-events";
import { describeWriteFailure } from "../../lib/i18n-write-surface";
import { shortAddress } from "../../lib/members/members";
import { Button } from "../ui/button";
import { moduleReadFallback } from "../ui/module-read-notice";

type Notice = { kind: "ok" | "error" | "info"; text: string };

/**
 * SHI-305: AccessManager schedule / execute / cancel flow. Every write is simulated first. Execute is enabled only for the
 * scheduling wallet once the ETA passed (and before expiry); the operation id is `hashOperation(caller, target, data)`.
 */
export function DelayedOperationsPanel({ communityId }: { communityId: number }) {
  const t = getAccessDelayI18n();
  const chainId = useChainId();
  const account = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesRead;
  const accessManager = modules?.accessManager;
  const wallet = account.address as `0x${string}` | undefined;

  // Results are keyed by chain, AccessManager and wallet: anything read for another context is never shown or acted on.
  const contextKey = `${chainId}:${accessManager ?? ""}:${wallet?.toLowerCase() ?? ""}`;
  const keyRef = useRef(contextKey);
  keyRef.current = contextKey;
  const loadSeq = useRef(0);
  // Bumped on unmount and on any context change: a write whose simulation resolves later must not be submitted.
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );
  const [loaded, setLoaded] = useState<{ key: string; operations: PendingOperation[]; expiration: bigint; truncated: boolean; eventsError?: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<{ key: string; message: string } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ target: "", data: "", when: "" });
  const [lookup, setLookup] = useState({ caller: "", target: "", data: "" });
  const [lookupMessage, setLookupMessage] = useState<string | null>(null);

  const current = loaded && loaded.key === contextKey ? loaded : null;
  const readFailed = loadError && loadError.key === contextKey ? loadError.message : null;
  const operations = current?.operations ?? [];
  const expiration = current?.expiration ?? 0n;
  const truncated = current?.truncated ?? false;
  // Execute and Cancel only act on a successfully loaded context that matches the wallet and AccessManager on screen.
  const verifiedContext = Boolean(current) && !readFailed && !loading;

  const reload = useCallback(async () => {
    if (!publicClient || !accessManager) return;
    const key = contextKey;
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const result = await loadPendingOperations(publicClient as never, { accessManager });
      if (seq !== loadSeq.current || key !== keyRef.current) return;
      setLoaded({ key, operations: result.operations, expiration: result.expiration, truncated: result.truncated, eventsError: result.readError && describeChainEventsFailure(result.readError, chainId) });
    } catch (error) {
      if (seq === loadSeq.current && key === keyRef.current) {
        setLoadError({ key, message: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [publicClient, accessManager, contextKey, chainId]);

  useEffect(() => {
    generation.current += 1;
    setNotice(null);
    setLookupMessage(null);
    setLoaded(null);
    setLoadError(null);
  }, [contextKey]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function send(functionName: string, args: readonly unknown[]) {
    if (!publicClient || !wallet || !accessManager) return;
    const key = contextKey;
    const token = generation.current;
    setBusy(true);
    setNotice({ kind: "info", text: t.simulating });
    try {
      const hash = await sendSimulatedCall(
        { address: accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName, args },
        { publicClient: publicClient as never, wallet, writeContractAsync: writeContractAsync as never, chainId, isCurrent: () => generation.current === token && keyRef.current === key },
      );
      setNotice({ kind: "ok", text: `${t.sent} ${hash}` });
      await reload();
    } catch (error) {
      setNotice({ kind: "error", text: describeWriteFailure(error) });
    } finally {
      setBusy(false);
    }
  }

  const parsed = parseScheduleInput(form);
  const scheduleError = !form.target && !form.data ? "" : !parsed.ok ? { invalidTarget: t.errInvalidTarget, invalidData: t.errInvalidData, invalidWhen: t.errInvalidWhen }[parsed.reason] : "";

  async function onLookup(event: React.FormEvent) {
    event.preventDefault();
    setLookupMessage(null);
    const caller = lookup.caller.trim() || wallet || "";
    const input = parseScheduleInput({ target: lookup.target, data: lookup.data, when: "" });
    if (!isAddress(caller, { strict: false })) return setLookupMessage(t.errInvalidCaller);
    if (!input.ok) return setLookupMessage({ invalidTarget: t.errInvalidTarget, invalidData: t.errInvalidData, invalidWhen: t.errInvalidWhen }[input.reason]);
    if (!publicClient || !accessManager) return;
    const key = contextKey;
    try {
      const found = await lookupOperation(publicClient as never, { accessManager, caller: caller as `0x${string}`, target: input.target, data: input.data });
      if (key !== keyRef.current) return; // the context changed while reading
      if (!found) return setLookupMessage(t.lookupNone);
      const { operation, expiration: foundExpiration } = found;
      setLoaded((prev) =>
        prev && prev.key === key && !prev.operations.some((o) => o.operationId === operation.operationId)
          ? { ...prev, expiration: prev.expiration || foundExpiration, operations: [...prev.operations, operation] }
          : prev,
      );
    } catch (error) {
      if (key === keyRef.current) setLookupMessage(describeChainEventsFailure(error, chainId));
    }
  }

  if (!wallet) return <p>{t.walletDisconnected}</p>;
  const fallback = moduleReadFallback(modulesRead, accessManager, <p role="alert">{t.moduleMissing}</p>);
  if (fallback) return <>{fallback}</>;

  const now = BigInt(Math.floor(Date.now() / 1000));

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t.subtitle}</p>

      <section className="card-tight space-y-3 overflow-x-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{t.pendingTitle}</h2>
          <button type="button" className="btn-ghost" disabled={loading} onClick={() => void reload()}>
            {t.refresh}
          </button>
        </div>
        {loading ? <p>{t.loading}</p> : null}
        {readFailed ? <p role="alert">{t.loadFailed} {readFailed}</p> : null}
        {truncated ? <p className="text-xs">{t.truncated}</p> : null}
        {current?.eventsError ? <p role="alert" className="text-sm">{current.eventsError}</p> : null}
        {!loading && operations.length === 0 && !current?.eventsError ? <p>{t.empty}</p> : null}
        {operations.length > 0 ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left">
                <th>{t.colTarget}</th>
                <th>{t.colCaller}</th>
                <th>{t.colEta}</th>
                <th>{t.colStatus}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {operations.map((op) => {
                const info = classifyOperation({ schedule: op.schedule, now, expiration, caller: op.caller, wallet });
                if (info.status === "none") return null;
                const disabledReason = info.reason ? t.whyDisabled[info.reason] : "";
                return (
                  <tr key={op.operationId} data-testid="delayed-operation" data-status={info.status}>
                    <td className="py-1 font-mono">{shortAddress(op.target)}</td>
                    <td className="font-mono">{shortAddress(op.caller)}</td>
                    <td>{new Date(Number(op.schedule) * 1000).toLocaleString()}</td>
                    <td>
                      {t.status[info.status]}
                      {info.secondsLeft !== undefined ? <span className="block text-xs">{t.waitingFor} {info.secondsLeft.toString()}</span> : null}
                    </td>
                    <td className="space-x-2">
                      <Button
 type="button"

 disabled={!info.canExecute || busy || !verifiedContext}
 title={disabledReason}
 onClick={() => void send("execute", [op.target, op.data])}
 >
                        {t.execute}
                      </Button>
                      <button type="button" className="btn-ghost" disabled={busy || !verifiedContext} onClick={() => void send("cancel", [op.caller, op.target, op.data])}>
                        {t.cancel}
                      </button>
                      {disabledReason ? <span className="block text-xs">{disabledReason}</span> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : null}
      </section>

      <form
        className="card-tight space-y-3"
        aria-label={t.scheduleTitle}
        onSubmit={(event) => {
          event.preventDefault();
          if (parsed.ok) void send("schedule", [parsed.target, parsed.data, parsed.when]);
        }}
      >
        <h2 className="text-lg font-semibold">{t.scheduleTitle}</h2>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t.targetLabel}</span>
          <input className="w-full rounded-md border px-2 py-1 font-mono" value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })} placeholder="0x…" />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t.dataLabel}</span>
          <input className="w-full rounded-md border px-2 py-1 font-mono" value={form.data} onChange={(e) => setForm({ ...form, data: e.target.value })} placeholder="0x…" />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t.whenLabel}</span>
          <input type="datetime-local" className="w-full rounded-md border px-2 py-1" value={form.when} onChange={(e) => setForm({ ...form, when: e.target.value })} />
        </label>
        {scheduleError ? <p role="alert" className="text-sm text-red-700">{scheduleError}</p> : null}
        <Button type="submit" disabled={!parsed.ok || busy}>
          {t.schedule}
        </Button>
      </form>

      <form className="card-tight space-y-3" aria-label={t.lookupTitle} onSubmit={(event) => void onLookup(event)}>
        <h2 className="text-lg font-semibold">{t.lookupTitle}</h2>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t.callerLabel}</span>
          <input className="w-full rounded-md border px-2 py-1 font-mono" value={lookup.caller} onChange={(e) => setLookup({ ...lookup, caller: e.target.value })} placeholder={wallet} />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t.targetLabel}</span>
          <input className="w-full rounded-md border px-2 py-1 font-mono" value={lookup.target} onChange={(e) => setLookup({ ...lookup, target: e.target.value })} placeholder="0x…" />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t.dataLabel}</span>
          <input className="w-full rounded-md border px-2 py-1 font-mono" value={lookup.data} onChange={(e) => setLookup({ ...lookup, data: e.target.value })} placeholder="0x…" />
        </label>
        <button type="submit" className="btn-ghost">{t.lookup}</button>
        {lookupMessage ? <p role="status" className="text-sm">{lookupMessage}</p> : null}
      </form>

      {notice ? (
        <p role={notice.kind === "error" ? "alert" : "status"} className={notice.kind === "error" ? "text-sm text-red-700" : "text-sm"}>
          {notice.text}
        </p>
      ) : null}
    </div>
  );
}
