"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { encodeFunctionData, type Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";

import { getContractConfig } from "../../lib/contracts";
import { SHIFT_ACCESS_MANAGER_ABI } from "../../lib/deploy/compiled-abis";
import { buildModuleCallProposalHref, persistModuleCallDraft } from "../../lib/admin/module-call";
import { getRolesI18n } from "../../lib/i18n-roles";
import {
  ACCESS_ROLE_IDS,
  COMMUNITY_ROLE_HASHES,
  accessRoleLabelKey,
  assessRoleChange,
  type RoleChangeContext,
} from "../../lib/roles/roles";

type Props = {
  communityId: number;
  source: "access" | "community";
  action: "grant" | "revoke";
  accessManager?: string;
  context: RoleChangeContext;
  onDone?: () => void;
  /** Prefill for "revoke" rows. */
  initial?: { roleKey: string; account: string };
};

/**
 * Role grant/revoke. Fail-closed validation, simulate before send (no gas override), and a governance
 * fallback (prefilled proposal draft / calldata) when the wallet lacks direct authority.
 */
export function RoleChangeForm({ communityId, source, action, accessManager, context, onDone, initial }: Props) {
  const t = getRolesI18n();
  const chainId = useChainId();
  const account = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const [roleKey, setRoleKey] = useState(initial?.roleKey ?? (source === "access" ? "3" : COMMUNITY_ROLE_HASHES.moderator));
  const reasonId = useId();
  const [holder, setHolder] = useState(initial?.account ?? "");
  const [delay, setDelay] = useState("0");
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [fallback, setFallback] = useState<{ target: string; calldata: string; draftSaved: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const registry = (() => {
    try {
      return getContractConfig("communityRegistry", chainId);
    } catch {
      return null;
    }
  })();

  const assessment = assessRoleChange({ source, action, roleKey, account: holder }, context);
  const reason = !assessment.ok
    ? { unknownRole: t.errUnknownRole, invalidAccount: holder ? t.errInvalidAccount : "", lastAdmin: t.errLastAdmin }[assessment.reason]
    : "";
  const target = source === "access" ? accessManager : registry?.address;
  const abi = (source === "access" ? SHIFT_ACCESS_MANAGER_ABI : registry?.abi) as Abi | undefined;

  const call = (() => {
    if (!assessment.ok) return null;
    if (source === "access") {
      const delaySeconds = Math.max(0, Number(delay) || 0);
      return action === "grant"
        ? { functionName: "grantRole", args: [BigInt(roleKey), holder, delaySeconds] }
        : { functionName: "revokeRole", args: [BigInt(roleKey), holder] };
    }
    return {
      functionName: action === "grant" ? "grantCommunityRole" : "revokeCommunityRole",
      args: [BigInt(communityId), holder, roleKey],
    };
  })();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setStatus(null);
    setFallback(null);
    if (!assessment.ok || !call || !target || !abi || !publicClient) return;
    if (assessment.needsConfirmation && !confirmed) {
      setStatus({ kind: "error", text: t.confirmProtected });
      return;
    }
    setBusy(true);
    setStatus({ kind: "info", text: t.simulating });
    try {
      const { request } = await publicClient.simulateContract({
        account: account.address,
        address: target as `0x${string}`,
        abi,
        functionName: call.functionName,
        args: call.args,
      } as never);
      const hash = await writeContractAsync(request as never);
      setStatus({ kind: "ok", text: `${t.sent} ${hash}` });
      onDone?.();
    } catch (error) {
      const short = (error as { shortMessage?: string })?.shortMessage ?? (error instanceof Error ? error.message : String(error));
      setStatus({ kind: "error", text: `${t.simulationFailed} ${short}` });
      const calldata = encodeFunctionData({ abi, functionName: call.functionName, args: call.args } as never);
      const summary = `${action === "grant" ? t.summaryGrant : t.summaryRevoke} ${roleKey} → ${holder}`;
      const draftSaved =
        source === "community"
          ? persistModuleCallDraft(communityId, { targetId: "communityRegistry", functionName: call.functionName, args: call.args, summary })
          : false;
      setFallback({ target, calldata, draftSaved });
    } finally {
      setBusy(false);
    }
  }

  const names = t.roleNames as Record<string, string>;
  const options =
    source === "access"
      ? ACCESS_ROLE_IDS.map((id) => ({ value: String(id), label: `${id} · ${names[accessRoleLabelKey(id) ?? ""]}` }))
      : [
          { value: COMMUNITY_ROLE_HASHES.moderator, label: names.moderator },
          { value: COMMUNITY_ROLE_HASHES.curator, label: names.curator },
        ];

  return (
    <form onSubmit={submit} className="card-tight space-y-3" aria-label={`${action === "grant" ? t.grant : t.revoke} ${source}`}>
      <h3 className="text-base font-semibold">{action === "grant" ? t.grant : t.revoke}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-medium">{t.roleLabel}</span>
          <select className="w-full rounded-md border px-2 py-1" value={roleKey} onChange={(e) => setRoleKey(e.target.value)}>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">{t.accountLabel}</span>
          <input className="w-full rounded-md border px-2 py-1 font-mono" value={holder} placeholder="0x…" aria-invalid={reason ? true : undefined} aria-describedby={reason ? reasonId : undefined} onChange={(e) => setHolder(e.target.value.trim())} />
        </label>
        {source === "access" && action === "grant" ? (
          <label className="space-y-1 text-sm">
            <span className="font-medium">{t.delayLabel}</span>
            <input className="w-full rounded-md border px-2 py-1" value={delay} inputMode="numeric" onChange={(e) => setDelay(e.target.value)} />
          </label>
        ) : null}
      </div>
      {reason ? <p id={reasonId} role="alert" className="text-sm text-red-700">{reason}</p> : null}
      {assessment.ok && assessment.needsConfirmation ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span>{t.confirmProtected}</span>
        </label>
      ) : null}
      <button type="submit" className="btn-primary" disabled={!assessment.ok || busy || account.status !== "connected" || !target}>
        {action === "grant" ? t.grant : t.revoke}
      </button>
      {status ? <p role={status.kind === "error" ? "alert" : "status"} className={status.kind === "error" ? "text-sm text-red-700" : "text-sm"}>{status.text}</p> : null}
      {fallback ? (
        <div className="space-y-1 text-xs" data-testid="governance-fallback">
          <p>{t.governanceHint}</p>
          {fallback.draftSaved ? (
            <Link className="underline" href={buildModuleCallProposalHref(communityId)}>
              {t.openBuilder}
            </Link>
          ) : null}
          <p>
            {t.target}: <span className="font-mono break-all">{fallback.target}</span>
          </p>
          <p>
            {t.calldata}: <span className="font-mono break-all">{fallback.calldata}</span>
          </p>
        </div>
      ) : null}
    </form>
  );
}
