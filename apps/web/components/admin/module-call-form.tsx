"use client";

import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { encodeFunctionData, type Abi } from "viem";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";

import { useModuleCallAuthority } from "../../hooks/useModuleCallAuthority";
import {
  buildModuleCallProposalHref,
  parseFormValues,
  persistModuleCallDraft,
  type FormFieldSpec,
} from "../../lib/admin/module-call";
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
  labels: ModuleCallFormLabels;
  onSuccess?: (hash: string) => void;
};

/**
 * One privileged module call. Executes directly only when AccessManager.canCall is an immediate grant;
 * otherwise it stores the exact call for the governance proposal builder. No app-side authority.
 */
export function ModuleCallForm(props: Props) {
  const { communityId, targetId, target, accessManager, abi, functionName, fields, labels } = props;
  const uid = useId();
  const account = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.name, f.defaultValue ?? ""]))
  );
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  const [busy, setBusy] = useState(false);

  const checked = useModuleCallAuthority({
    walletAddress: account.address,
    target,
    accessManager,
    abi,
    functionName,
    publicClient: publicClient as never,
    enabled: account.status === "connected" && Boolean(target) && !props.unrestricted,
  });
  const authority = props.unrestricted
    ? { status: "verified" as const, hasDirectWrite: true, isChecking: false }
    : checked;

  const disabledReason = useMemo(() => {
    if (!target) return labels.moduleMissing;
    if (account.status !== "connected") return labels.walletDisconnected;
    return null;
  }, [account.status, labels, target]);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setMessage(null);
    setDraftReady(false);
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

    if (authority.hasDirectWrite && target) {
      setBusy(true);
      try {
        const hash = await writeContractAsync({ address: target as `0x${string}`, abi, functionName, args } as never);
        setMessage({ kind: "ok", text: `${labels.success} ${hash}` });
        props.onSuccess?.(String(hash));
      } catch (error) {
        const short = (error as { shortMessage?: string })?.shortMessage;
        setMessage({ kind: "error", text: short ?? (error instanceof Error ? error.message : String(error)) });
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!targetId) {
      const data = encodeFunctionData({ abi, functionName, args } as never);
      setMessage({ kind: "ok", text: `${labels.manualProposal ?? ""} target=${target} data=${data}`.trim() });
      return;
    }

    const saved = persistModuleCallDraft(communityId, { targetId, functionName, args, summary });
    setDraftReady(saved);
    setMessage({ kind: saved ? "ok" : "error", text: saved ? labels.draftSaved : labels.draftFailed });
  }

  const authorityText =
    authority.isChecking || authority.status === "unknown"
      ? labels.authorityChecking
      : authority.hasDirectWrite
        ? labels.authorityVerified
        : labels.authorityGovernance;

  return (
    <form onSubmit={onSubmit} className="card-tight space-y-3" aria-label={labels.title}>
      <h3 className="text-base font-semibold">{labels.title}</h3>
      <p className="text-xs text-muted-foreground" data-testid={`authority-${functionName}`}>
        {disabledReason ?? authorityText}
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
        <button type="submit" className="btn-primary" disabled={Boolean(disabledReason) || busy}>
          {authority.hasDirectWrite ? labels.submitDirect : labels.submitGovernance}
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
