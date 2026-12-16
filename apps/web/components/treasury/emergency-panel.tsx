"use client";

import Link from "next/link";
import type { Route } from "next";
import { useId, useState } from "react";
import type { Address } from "viem";

import { buildModuleCallProposalHref, type ModuleCallDraft } from "../../lib/admin/module-call";
import type { AppLocale } from "../../lib/i18n";
import { fillTemplate } from "../../lib/i18n-economy-treasury";
import { getTreasurySpendI18n } from "../../lib/i18n-treasury-spend";
import {
  buildLimitsProposalAction,
  deriveEmergencyView,
  formatCountdown,
  type AdminOpStatus,
  type EmergencyAuthority,
  type LimitsProposalInput,
  type PauseState,
} from "../../lib/treasury/emergency";
import { TreasuryFormError, formErrorText, type TreasuryFormField } from "../../lib/treasury/errors";
import { formatTimestamp } from "../../lib/treasury/format";
import { PauseRevertedError } from "../../lib/treasury/pause-flow";
import { Input } from "../ui/input";
import { Button } from "../ui/button";

export type EmergencyPanelProps = {
  communityId: number;
  locale?: AppLocale;
  /** On-chain role reads (thin injectable authority input): null = unknown, nothing is shown. */
  authority: EmergencyAuthority;
  pause: PauseState;
  now: number;
  guard: Address | null;
  adapter: Address | null;
  paramController: Address | null;
  tokens?: Array<{ address: string; symbol?: string | null }>;
  /** Status of the admin operation whose hash is typed (read from `guard.adminOpEta`). */
  adminOp: { hash: string; status: AdminOpStatus } | null;
  onHashChange?: (hash: string | null) => void;
  /** Sends `guard.pause()` and resolves to the transaction hash once the receipt is confirmed (rejects when it reverts). */
  onPause: () => Promise<string>;
  persist: {
    guardCall: (call: { functionName: string; args: unknown[]; summary: string }) => boolean;
    moduleCall: (draft: ModuleCallDraft) => boolean;
  };
  guardiansHref: string;
};

const BYTES32 = /^0x[0-9a-fA-F]{64}$/;

export function EmergencyPanel(props: EmergencyPanelProps) {
  const i18n = getTreasurySpendI18n(props.locale ?? "en");
  const t = i18n.emergency;
  const locale: AppLocale = props.locale ?? "en";
  const uid = useId();
  const view = deriveEmergencyView({ authority: props.authority, pause: props.pause, now: props.now });
  const [hash, setHash] = useState("");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string; draft?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [limitInputs, setLimitInputs] = useState({ windowBps: "", windowSeconds: "", windowAbs: "", windowAbsToken: "", capBps: "", capToken: "" });

  if (!view.visible) return null;

  const paused = view.stateKnown && props.pause.paused === true && props.now < (props.pause.pausedUntil ?? 0);

  async function doPause() {
    setBusy(true);
    setMessage(null);
    try {
      const tx = await props.onPause();
      setMessage({ kind: "ok", text: fillTemplate(t.pauseConfirmed, { hash: tx }) });
    } catch (error) {
      setMessage({
        kind: "error",
        text: error instanceof PauseRevertedError ? t.pauseReverted : `${t.pauseFailed}: ${(error as { shortMessage?: string })?.shortMessage ?? (error instanceof Error ? error.message : String(error))}`,
      });
    } finally {
      setBusy(false);
    }
  }

  function changeHash(value: string) {
    setHash(value);
    props.onHashChange?.(BYTES32.test(value.trim()) ? value.trim() : null);
  }

  function adminOpCall(functionName: "announceAdminOp" | "cancelAdminOp", summary: string) {
    const value = hash.trim();
    if (!BYTES32.test(value)) {
      setMessage({ kind: "error", text: formErrorText(new TreasuryFormError("bytes32Expected", { field: "opHash" }), i18n) });
      return;
    }
    const ok = props.persist.guardCall({ functionName, args: [value], summary: `${summary} ${value}` });
    setMessage({ kind: ok ? "ok" : "error", text: ok ? t.limitsSaved : t.limitsFailed, draft: ok });
  }

  function prepareLimit(label: string, build: () => LimitsProposalInput) {
    try {
      const action = buildLimitsProposalAction({ ...build(), summaries: i18n.summaries });
      const ok = props.persist.moduleCall({ targetId: action.composer.targetId, functionName: action.composer.functionName, args: action.composer.args, summary: action.summary });
      setMessage({ kind: ok ? "ok" : "error", text: ok ? `${label}: ${t.limitsSaved}` : t.limitsFailed, draft: ok });
    } catch (error) {
      setMessage({ kind: "error", text: formErrorText(error, i18n) });
    }
  }

  const uint = (raw: string, field: TreasuryFormField): bigint => {
    if (!/^\d+$/.test(raw.trim())) throw new TreasuryFormError("uintExpected", { field });
    return BigInt(raw.trim());
  };
  const addr = (raw: string, field: TreasuryFormField): Address => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(raw.trim())) throw new TreasuryFormError("addressExpected", { field });
    return raw.trim() as Address;
  };

  const op = props.adminOp?.status;
  const opText =
    !op || op.kind === "none"
      ? t.opNone
      : op.kind === "waiting"
        ? fillTemplate(t.opWaiting, { time: formatCountdown(op.remaining) })
        : op.kind === "ready"
          ? fillTemplate(t.opReady, { time: formatCountdown(op.expiresIn) })
          : t.opExpired;

  const pauseReason = view.pause.disabledReason && view.pause.disabledReason !== "notAuthorized" ? t.pauseDisabled[view.pause.disabledReason] : null;

  return (
    <section className="card-tight space-y-4 text-sm" aria-labelledby={`${uid}-title`} data-testid="emergency-panel">
      <h2 id={`${uid}-title`} className="text-base font-semibold">{t.title}</h2>
      <p>{t.note}</p>

      <div className="space-y-1">
        <p>
          <strong>{t.state}:</strong>{" "}
          <span>{!view.stateKnown ? t.stateUnavailable : paused ? fillTemplate(t.pausedUntil, { until: formatTimestamp(props.pause.pausedUntil ?? 0, locale) }) : t.running}</span>
          {paused ? (
            <>
              {" · "}
              <span>{fillTemplate(t.pausedRemaining, { time: formatCountdown(view.pauseRemaining) })}</span>
            </>
          ) : null}
        </p>
        {view.cooldownRemaining > 0 ? <p>{fillTemplate(t.cooldown, { time: formatCountdown(view.cooldownRemaining) })}</p> : null}
        <Button type="button" disabled={!view.pause.available || busy} aria-describedby={pauseReason ? `${uid}-pause-reason` : undefined} onClick={() => void doPause()}>
          {t.pause}
        </Button>
        {pauseReason ? <p id={`${uid}-pause-reason`}>{pauseReason}</p> : null}
      </div>

      {view.unpause.visible ? (
        <div className="space-y-1">
          <button
            type="button"
            className="btn-secondary"
            disabled={!view.unpause.available}
            aria-describedby={`${uid}-unpause-help`}
            onClick={() => {
              const ok = props.persist.guardCall({ functionName: "unpause", args: [], summary: t.unpause });
              setMessage({ kind: ok ? "ok" : "error", text: ok ? t.limitsSaved : t.limitsFailed, draft: ok });
            }}
          >
            {t.unpause}
          </button>
          <p id={`${uid}-unpause-help`}>{view.unpause.available ? t.unpauseHelp : t.unpauseDisabled}</p>
        </div>
      ) : null}

      {view.adminOps ? (
        <div className="space-y-2">
          <h3 className="font-semibold">{t.adminOpsTitle}</h3>
          <p>{t.adminOpsHelp}</p>
          <label className="block space-y-1">
            <span>{t.opHash}</span>
            <input className="w-full rounded-md border px-2 py-1 font-mono text-xs" value={hash} onChange={(e) => changeHash(e.target.value)} />
          </label>
          <p data-testid="admin-op-status">{opText}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-secondary" onClick={() => adminOpCall("announceAdminOp", t.announce)}>{t.announce}</button>
            <button type="button" className="btn-secondary" onClick={() => adminOpCall("cancelAdminOp", t.cancel)}>{t.cancel}</button>
          </div>
        </div>
      ) : null}

      {view.adminOps ? (
        <div className="space-y-1">
          <h3 className="font-semibold">{t.guardiansTitle}</h3>
          <p>{t.guardiansHelp}</p>
          <Link className="underline" href={props.guardiansHref as Route}>{t.guardiansLink}</Link>
        </div>
      ) : null}

      {view.limitsHelper ? (
        <div className="space-y-3">
          <h3 className="font-semibold">{t.limitsTitle}</h3>
          <p>{t.limitsHelp}</p>
          <datalist id={`${uid}-tokens`}>
            {(props.tokens ?? []).map((tk) => (
              <option key={tk.address} value={tk.address}>{tk.symbol ?? ""}</option>
            ))}
          </datalist>
          {props.paramController ? (
            <>
              <LimitRow tokenLabel={t.token} label={t.windowBps} value={limitInputs.windowBps} onChange={(v) => setLimitInputs((s) => ({ ...s, windowBps: v }))} action={t.limitsPropose}
                onSubmit={() => prepareLimit(t.windowBps, () => ({ kind: "windowBps", communityId: props.communityId, paramController: props.paramController as Address, value: uint(limitInputs.windowBps, "value") }))} />
              <LimitRow tokenLabel={t.token} label={t.windowSeconds} value={limitInputs.windowSeconds} onChange={(v) => setLimitInputs((s) => ({ ...s, windowSeconds: v }))} action={t.limitsPropose}
                onSubmit={() => prepareLimit(t.windowSeconds, () => ({ kind: "windowSeconds", communityId: props.communityId, paramController: props.paramController as Address, value: uint(limitInputs.windowSeconds, "value") }))} />
              <LimitRow tokenLabel={t.token} label={t.windowAbs} value={limitInputs.windowAbs} onChange={(v) => setLimitInputs((s) => ({ ...s, windowAbs: v }))} action={t.limitsPropose}
                token={{ value: limitInputs.windowAbsToken, listId: `${uid}-tokens`, onChange: (v) => setLimitInputs((s) => ({ ...s, windowAbsToken: v })) }}
                onSubmit={() => prepareLimit(t.windowAbs, () => ({ kind: "windowAbs", communityId: props.communityId, paramController: props.paramController as Address, token: addr(limitInputs.windowAbsToken, "token"), value: uint(limitInputs.windowAbs, "value") }))} />
            </>
          ) : null}
          {props.adapter ? (
            <LimitRow tokenLabel={t.token} label={t.capBps} value={limitInputs.capBps} onChange={(v) => setLimitInputs((s) => ({ ...s, capBps: v }))} action={t.limitsPropose}
              token={{ value: limitInputs.capToken, listId: `${uid}-tokens`, onChange: (v) => setLimitInputs((s) => ({ ...s, capToken: v })) }}
              onSubmit={() => prepareLimit(t.capBps, () => ({ kind: "capBps", adapter: props.adapter as Address, token: addr(limitInputs.capToken, "token"), bps: Number(uint(limitInputs.capBps, "value")) }))} />
          ) : null}
        </div>
      ) : null}

      {message ? (
        <p role={message.kind === "error" ? "alert" : "status"}>
          {message.text}
          {message.draft ? (
            <>
              {" "}
              <Link className="underline" href={buildModuleCallProposalHref(props.communityId)}>{t.openComposer}</Link>
            </>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}

function LimitRow(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  action: string;
  onSubmit: () => void;
  token?: { value: string; listId: string; onChange: (v: string) => void };
  tokenLabel: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-end gap-2">
      {props.token ? (
        <label className="space-y-1">
          <span>{props.tokenLabel}</span>
          <Input className="rounded-md border px-2 py-1 font-mono text-xs" list={props.token.listId} value={props.token.value} onChange={(e) => props.token?.onChange(e.target.value)} placeholder="0x…" />
        </label>
      ) : null}
      <label className="space-y-1" htmlFor={`${id}-v`}>
        <span>{props.label}</span>
        <Input id={`${id}-v`} className="rounded-md border px-2 py-1" inputMode="numeric" value={props.value} onChange={(e) => props.onChange(e.target.value)} />
      </label>
      <button type="button" className="btn-secondary" aria-label={`${props.action}: ${props.label}`} onClick={props.onSubmit}>
        {props.action}
      </button>
    </div>
  );
}
