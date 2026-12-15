"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { encodeFunctionData, type Abi } from "viem";

import { useWriteSurface } from "../../hooks/useWriteSurface";
import { buildModuleCallProposalHref, parseFormValues, type FormFieldSpec } from "../../lib/admin/module-call";
import type { WriteSurface } from "../../lib/admin/write-surface";
import { describeWriteSurfaceReason } from "../../lib/i18n-write-surface";
import type { ActionTargetId } from "../../lib/actions/registry";

export type ModuleCallFormLabels = {
  title: string;
  submitDirect: string;
  submitGovernance: string;
  authorityVerified: string;
  authorityGovernance: string;
  authorityChecking: string;
  walletDisconnected: string;
  moduleMissing: string;
  success: string;
  draftSaved: string;
  draftFailed: string;
  governanceLink: string;
  /** Shown with the raw calldata when the module has no governance builder target. */
  manualProposal?: string;
};

type Props = {
  communityId: number;
  /** Governance builder target; omit when the module is not in the proposal allowlist (calldata is shown instead). */
  targetId?: ActionTargetId;
  target?: string;
  accessManager?: string;
  abi: Abi;
  functionName: string;
  fields: FormFieldSpec[];
  /** Maps parsed field values to contract arguments. */
  buildArgs: (values: Record<string, unknown>) => unknown[];
  summary: (values: Record<string, unknown>) => string;
  /** Function is not `restricted` on-chain (e.g. holder claims): no AccessManager check, always direct. */
  unrestricted?: boolean;
  /** CommunityRegistry/ParamController writer: a registered registry timelock moves the write to a proposal. */
  timelockGated?: boolean;
  labels: ModuleCallFormLabels;
  onSuccess?: (hash: string) => void;
  /** Report success (and call `onSuccess`) only once the transaction is confirmed. */
  waitForReceipt?: boolean;
};

/**
 * One privileged module call on top of `useWriteSurface`: direct (simulated first) when the wallet can call,
 * a governance proposal draft when only the timelock can, disabled with a reason otherwise.
 */
export function ModuleCallForm(props: Props) {
  const { communityId, targetId, target, accessManager, abi, functionName, fields, labels } = props;
  const uid = useId();
  const writer = useWriteSurface({
    communityId,
    targetId,
    target,
    accessManager,
    abi,
    functionName,
    unrestricted: props.unrestricted,
    timelockGated: props.timelockGated,
  });
  const { surface } = writer;
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.name, f.defaultValue ?? ""]))
  );
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setMessage(null);
    setDraftReady(false);
    if (surface.kind === "disabled") return;
    let args: unknown[];
    let summary: string;
    try {
      const parsed = parseFormValues(fields, values);
      args = props.buildArgs(parsed);
      summary = props.summary(parsed);
    } catch (error) {
      setMessage({ kind: "error", text: error instanceof Error ? error.message : String(error) });
      return;
    }

    if (surface.kind === "direct") {
      setBusy(true);
      try {
        const { txHash } = await writer.execute(args, { waitForReceipt: props.waitForReceipt ?? false });
        setMessage({ kind: "ok", text: `${labels.success} ${txHash}` });
        props.onSuccess?.(String(txHash));
      } catch (error) {
        setMessage({ kind: "error", text: error instanceof Error ? error.message : String(error) });
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!writer.hasProposalTarget) {
      const data = encodeFunctionData({ abi, functionName, args } as never);
      setMessage({ kind: "ok", text: `${labels.manualProposal ?? ""} target=${writer.target} data=${data}`.trim() });
      return;
    }

    const saved = writer.prepareProposal(args, summary);
    setDraftReady(saved);
    setMessage({ kind: saved ? "ok" : "error", text: saved ? labels.draftSaved : labels.draftFailed });
  }

  const statusText = describeSurface(surface, props);

  return (
    <form onSubmit={onSubmit} className="card-tight space-y-3" aria-label={labels.title}>
      <h3 className="text-base font-semibold">{labels.title}</h3>
      <p id={`${uid}-authority`} className="text-xs text-muted-foreground" data-testid={`authority-${functionName}`}>
        {statusText}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((field) => (
          <label key={field.name} className="space-y-1 text-sm">
            <span className="font-medium">{field.label}</span>
            {field.kind === "bool" ? (
              <select
                className="w-full rounded-md border px-2 py-1"
                value={values[field.name]}
                aria-describedby={field.help ? `${uid}-${field.name}-help` : undefined}
                onChange={(e) => setValues((v) => ({ ...v, [field.name]: e.target.value }))}
              >
                <option value="true">true</option>
                <option value="false">false</option>
              </select>
            ) : (
              <input
                className="w-full rounded-md border px-2 py-1"
                value={values[field.name]}
                placeholder={field.placeholder}
                aria-describedby={field.help ? `${uid}-${field.name}-help` : undefined}
                onChange={(e) => setValues((v) => ({ ...v, [field.name]: e.target.value }))}
              />
            )}
            {field.help ? <span id={`${uid}-${field.name}-help`} className="block text-xs text-muted-foreground">{field.help}</span> : null}
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn-primary" disabled={surface.kind === "disabled" || busy} aria-describedby={`${uid}-authority`}>
          {surface.kind === "proposal" ? labels.submitGovernance : labels.submitDirect}
        </button>
        {draftReady ? (
          <Link className="text-sm underline" href={buildModuleCallProposalHref(communityId)}>
            {labels.governanceLink}
          </Link>
        ) : null}
      </div>
      {message ? (
        <p role={message.kind === "ok" ? "status" : "alert"} className={message.kind === "ok" ? "text-sm text-green-700" : "text-sm text-red-700"}>
          {message.text}
        </p>
      ) : null}
    </form>
  );
}

/** Caller-localized labels win for the reasons they already cover; the rest come from the shared dictionary. */
function describeSurface(surface: WriteSurface, props: Pick<Props, "functionName" | "labels">): string {
  const { labels, functionName } = props;
  if (surface.kind === "direct") return labels.authorityVerified;
  if (surface.kind === "proposal") return labels.authorityGovernance;
  if (surface.reason === "wallet_disconnected") return labels.walletDisconnected;
  if (surface.reason === "module_unresolved") return labels.moduleMissing;
  if (surface.reason === "checking") return labels.authorityChecking;
  return describeWriteSurfaceReason(surface.reason, { roleId: surface.roleId, functionName });
}
