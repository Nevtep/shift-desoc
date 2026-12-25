"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { encodeFunctionData, type Abi } from "viem";

import { useWriteSurface, type WritePhase } from "../../hooks/useWriteSurface";
import { buildModuleCallProposalHref, parseFormValues, type FormFieldSpec } from "../../lib/admin/module-call";
import type { WriteSurface } from "../../lib/admin/write-surface";
import { describeWriteSurfaceReason, getWriteSurfaceI18n } from "../../lib/i18n-write-surface";
import type { ActionTargetId } from "../../lib/actions/registry";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select } from "../ui/select";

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
  /** Field holding the caller's own SBT id, for `sbtPermitted` functions. */
  callerTokenField?: string;
  /** Payable function: view of the same contract that quotes the value to send. */
  valueFrom?: string;
  labels: ModuleCallFormLabels;
  onSuccess?: (hash: string) => void;
  /** Report success (and call `onSuccess`) only once the transaction is confirmed. */
  waitForReceipt?: boolean;
  /** Text for a failed direct call; its message by default. */
  mapError?: (error: unknown) => string;
};

/**
 * One privileged module call on top of `useWriteSurface`: direct (simulated first) when the wallet can call,
 * a governance proposal draft when only the timelock can, disabled with a reason otherwise.
 */
export function ModuleCallForm(props: Props) {
  const { communityId, targetId, target, accessManager, abi, functionName, fields, labels } = props;
  const uid = useId();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.name, f.defaultValue ?? ""]))
  );
  const callerToken = props.callerTokenField ? (values[props.callerTokenField] ?? "").trim() : "";
  const writer = useWriteSurface({
    communityId,
    targetId,
    target,
    accessManager,
    abi,
    functionName,
    unrestricted: props.unrestricted,
    timelockGated: props.timelockGated,
    callerTokenId: /^\d+$/.test(callerToken) ? BigInt(callerToken) : undefined,
  });
  const { surface } = writer;
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<WritePhase | null>(null);
  const ws = getWriteSurfaceI18n();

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
        const { txHash } = await writer.execute(args, {
          waitForReceipt: props.waitForReceipt ?? false,
          valueFrom: props.valueFrom,
          onPhase: (next) => setPhase(next),
        });
        setMessage({ kind: "ok", text: `${labels.success} ${txHash}` });
        props.onSuccess?.(String(txHash));
      } catch (error) {
        setMessage({ kind: "error", text: props.mapError ? props.mapError(error) : error instanceof Error ? error.message : String(error) });
      } finally {
        setBusy(false);
        setPhase(null);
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
      {surface.kind === "disabled" && surface.reason === "modules_unreadable" ? (
        <Button variant="secondary" onClick={writer.retryModules}>
          {ws.retryModules}
        </Button>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((field) => (
          <label key={field.name} className="space-y-1 text-sm">
            <span className="font-medium">{field.label}</span>
            {field.options ? (
              <Select
                value={values[field.name]}
                aria-describedby={field.help ? `${uid}-${field.name}-help` : undefined}
                onChange={(e) => setValues((v) => ({ ...v, [field.name]: e.target.value }))}
              >
                {field.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            ) : field.kind === "bool" ? (
              <Select
                value={values[field.name]}
                aria-describedby={field.help ? `${uid}-${field.name}-help` : undefined}
                onChange={(e) => setValues((v) => ({ ...v, [field.name]: e.target.value }))}
              >
                <option value="true">true</option>
                <option value="false">false</option>
              </Select>
            ) : (
              <Input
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
        <Button type="submit" busy={busy} disabled={surface.kind === "disabled"} aria-describedby={`${uid}-authority`}>
          {surface.kind === "proposal" ? labels.submitGovernance : labels.submitDirect}
        </Button>
        {draftReady ? (
          <Link className="text-sm underline" href={buildModuleCallProposalHref(communityId)}>
            {labels.governanceLink}
          </Link>
        ) : null}
      </div>
      {busy && phase ? (
        <p role="status" className="text-sm">
          {{ simulating: ws.simulating, awaiting_signature: ws.awaitingSignature, confirming: ws.confirming }[phase]}
        </p>
      ) : null}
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
  if (surface.kind === "direct") return surface.asPositionHolder ? getWriteSurfaceI18n().positionHolder : labels.authorityVerified;
  if (surface.kind === "proposal") return labels.authorityGovernance;
  if (surface.reason === "wallet_disconnected") return labels.walletDisconnected;
  if (surface.reason === "module_unresolved") return labels.moduleMissing;
  if (surface.reason === "checking") return labels.authorityChecking;
  return describeWriteSurfaceReason(surface.reason, { roleId: surface.roleId, functionName });
}
