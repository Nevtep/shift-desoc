"use client";

import Link from "next/link";
import type { Route } from "next";
import { useId, useRef, useState } from "react";

import type { AppLocale } from "../../lib/i18n";
import { fillTemplate } from "../../lib/i18n-economy-treasury";
import { getTreasurySpendI18n } from "../../lib/i18n-treasury-spend";
import { formErrorText } from "../../lib/treasury/errors";
import { preflightRows, type PreflightChain, type PreflightResult } from "../../lib/treasury/preflight";
import { MAX_PAY_ROWS, type SafeWrapReader, type TreasuryAction } from "../../lib/treasury/spend-builder";
import { assembleSpend, emptySpendForm, type SpendContext, type SpendForm, type SpendTemplate } from "../../lib/treasury/spend-form";
import { Select } from "../ui/select";
import { Button } from "../ui/button";

export type SpendBuilderProps = {
  communityId: number;
  locale?: AppLocale;
  context: SpendContext;
  reader: SafeWrapReader | null;
  chain: PreflightChain | null;
  /** Thin injectable authority input: whether the connected wallet may create a proposal. */
  canCreate: { allowed: boolean; reason: "noWallet" | null };
  now: number;
  windowSeconds?: number | null;
  /** Stores the ordered actions for the composer (default: lib/treasury/draft#persistSpendDraft). */
  persist: (communityId: number, actions: TreasuryAction[]) => boolean;
  composerHref: string;
};

const TEMPLATES: SpendTemplate[] = ["pay", "payNew", "offramp", "redeem", "router", "vault"];

type Checked = { actions: TreasuryAction[]; result: PreflightResult; pending: string[] };

export function SpendBuilder(props: SpendBuilderProps) {
  const locale: AppLocale = props.locale ?? "en";
  const i18n = getTreasurySpendI18n(locale);
  const t = i18n.builder;
  const uid = useId();
  const [form, setForm] = useState<SpendForm>(() => emptySpendForm("pay", props.context));
  const [checked, setChecked] = useState<Checked | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<"ok" | "error" | null>(null);

  // Only the latest check may publish its result: an older in-flight one must never overwrite a newer form state.
  const requestId = useRef(0);

  const update = (next: SpendForm) => {
    requestId.current += 1;
    setBusy(false);
    setForm(next);
    setChecked(null);
    setSaved(null);
    setError(null);
  };
  const setRow = (index: number, patch: Partial<{ to: string; amount: string }>) =>
    update({ ...form, rows: form.rows.map((r, i) => (i === index ? { ...r, ...patch } : r)) });

  async function runCheck() {
    setError(null);
    setSaved(null);
    if (!props.reader || !props.chain) {
      setError(t.unavailableCheck);
      return;
    }
    const id = ++requestId.current;
    setBusy(true);
    try {
      const assembled = await assembleSpend(props.reader, form, { ...props.context, summaries: i18n.summaries });
      const result = await preflightRows(props.chain, assembled.rows, {
        now: props.now,
        windowSeconds: props.windowSeconds ?? null,
        pendingDestinations: assembled.pendingDestinations,
      });
      if (id !== requestId.current) return;
      setChecked({ actions: assembled.actions, result, pending: assembled.pendingDestinations });
    } catch (e) {
      if (id !== requestId.current) return;
      setChecked(null);
      setError(formErrorText(e, i18n));
    } finally {
      if (id === requestId.current) setBusy(false);
    }
  }

  const createState: { disabled: boolean; reason: string | null } = !checked
    ? { disabled: true, reason: t.createDisabledNoCheck }
    : !checked.result.canCreate
      ? { disabled: true, reason: t.createDisabledBlocked }
      : !props.canCreate.allowed
        ? { disabled: true, reason: t.createDisabledNoAuthority }
        : { disabled: false, reason: null };

  function create() {
    if (!checked) return;
    setSaved(props.persist(props.communityId, checked.actions) ? "ok" : "error");
  }

  const rowLabels = form.template === "pay" || form.template === "payNew" || form.template === "offramp";
  const multi = form.template === "pay" || form.template === "payNew";
  const maxRows = form.template === "offramp" ? 1 : MAX_PAY_ROWS;

  return (
    <section className="card-tight space-y-4 text-sm" aria-labelledby={`${uid}-title`} data-testid="spend-builder">
      <h2 id={`${uid}-title`} className="text-base font-semibold">{t.title}</h2>
      <p>{t.intro}</p>

      <label className="block space-y-1">
        <span>{t.template}</span>
        <select
          className="w-full rounded-md border px-2 py-1"
          disabled={busy}
          value={form.template}
          onChange={(e) => update(emptySpendForm(e.target.value as SpendTemplate, props.context))}
        >
          {TEMPLATES.map((id) => (
            <option key={id} value={id}>{t.templates[id]}</option>
          ))}
        </select>
      </label>

      {form.template === "offramp" ? <p>{t.offrampHelp}</p> : null}
      {form.template === "redeem" ? <p>{t.redeemHelp}</p> : null}
      {form.template === "router" ? <p>{t.routerHelp}</p> : null}
      {form.template === "payNew" ? <p>{t.newDestinationNote}</p> : null}

      {form.template !== "redeem" ? (
        <label className="block space-y-1">
          <span>{t.token}</span>
          <input className="w-full rounded-md border px-2 py-1 font-mono text-xs" disabled={busy} value={form.token} onChange={(e) => update({ ...form, token: e.target.value })} />
        </label>
      ) : null}

      {form.template === "vault" ? (
        <>
          <label className="block space-y-1">
            <span>{t.vaultAdapter}</span>
            <input className="w-full rounded-md border px-2 py-1 font-mono text-xs" disabled={busy} value={form.vaultAdapter} onChange={(e) => update({ ...form, vaultAdapter: e.target.value })} />
          </label>
          <label className="block space-y-1">
            <span>{t.vaultMode}</span>
            <Select className="rounded-md border px-2 py-1" disabled={busy} value={form.vaultMode} onChange={(e) => update({ ...form, vaultMode: e.target.value as "deposit" | "withdraw" })}>
              <option value="deposit">{t.deposit}</option>
              <option value="withdraw">{t.withdraw}</option>
            </Select>
          </label>
        </>
      ) : null}

      {rowLabels ? (
        <fieldset className="space-y-2">
          <legend className="font-medium">{t.rows}</legend>
          {form.rows.map((row, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[1fr_12rem_auto]">
              <label className="space-y-1">
                <span>{`${t.recipient} ${i + 1}`}</span>
                <input className="w-full rounded-md border px-2 py-1 font-mono text-xs" disabled={busy} value={row.to} onChange={(e) => setRow(i, { to: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span>{`${t.amount} ${i + 1}`}</span>
                <input className="w-full rounded-md border px-2 py-1" inputMode="numeric" disabled={busy} value={row.amount} onChange={(e) => setRow(i, { amount: e.target.value })} />
              </label>
              {multi && form.rows.length > 1 ? (
                <button type="button" className="btn-secondary self-end" disabled={busy} onClick={() => update({ ...form, rows: form.rows.filter((_, j) => j !== i) })}>
                  {t.removeRow}
                </button>
              ) : null}
            </div>
          ))}
          {multi ? (
            <div className="space-y-1">
              <button type="button" className="btn-secondary" disabled={busy || form.rows.length >= maxRows} onClick={() => update({ ...form, rows: [...form.rows, { to: "", amount: "" }] })}>
                {t.addRow}
              </button>
              {form.rows.length >= maxRows ? <p>{fillTemplate(t.rowLimit, { max: MAX_PAY_ROWS })}</p> : null}
            </div>
          ) : null}
        </fieldset>
      ) : (
        <label className="block space-y-1">
          <span>{t.amount}</span>
          <input className="w-full rounded-md border px-2 py-1" inputMode="numeric" disabled={busy} value={form.amount} onChange={(e) => update({ ...form, amount: e.target.value })} />
        </label>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void runCheck()}>
          {busy ? t.checking : t.check}
        </button>
      </div>

      {error ? <p role="alert">{error}</p> : null}

      {checked ? (
        <div className="space-y-2" aria-live="polite" data-testid="preflight">
          <h3 className="font-semibold">{t.preflight}</h3>
          <ul className="space-y-2">
            {checked.result.rows.map((r, i) => (
              <li key={i} className="rounded-md border px-3 py-2" data-testid={`preflight-row-${i}`}>
                <p>
                  <span aria-hidden="true">{r.ok ? "✓ " : "✗ "}</span>
                  <strong>{r.ok ? t.rowOk : t.rowBlocked}</strong>
                  {" — "}
                  <span>{(t.reasons as Record<string, string>)[r.code] ?? r.code}</span>
                </p>
                {r.pendingSimulated ? <p>{t.pendingSimulated}</p> : null}
                {r.perTx ? <p>{r.perTx.kind === "cap" ? fillTemplate(t.perTxCap, { max: r.perTx.max?.toString() ?? "?" }) : r.perTx.kind === "off" ? t.perTxOff : null}</p> : null}
                {r.window ? (
                  <p>
                    {r.window.kind === "off"
                      ? t.windowOff
                      : r.window.kind === "active"
                        ? r.window.remaining !== null
                          ? fillTemplate(t.windowRemaining, { remaining: r.window.remaining.toString() })
                          : t.windowReset
                        : null}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
          <p>{t.recheck}</p>
        </div>
      ) : null}

      <div className="space-y-1">
        <Button type="button" disabled={createState.disabled || busy} aria-describedby={createState.reason ? `${uid}-why` : undefined} onClick={create}>
          {t.create}
        </Button>
        {createState.reason ? <p id={`${uid}-why`}>{createState.reason}</p> : null}
        {saved === "ok" ? (
          <p role="status">
            {t.created}{" "}
            <Link className="underline" href={props.composerHref as Route}>
              {t.openComposer}
            </Link>
          </p>
        ) : null}
        {saved === "error" ? <p role="alert">{t.createFailed}</p> : null}
      </div>
    </section>
  );
}
