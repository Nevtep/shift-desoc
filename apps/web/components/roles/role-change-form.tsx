"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { encodeFunctionData, type Abi } from "viem";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select } from "../ui/select";
import { useWriteSurface } from "../../hooks/useWriteSurface";
import { getTargetAbi } from "../../lib/actions/registry";
import { buildModuleCallProposalHref } from "../../lib/admin/module-call";
import { getRolesI18n } from "../../lib/i18n-roles";
import { describeWriteSurface, getWriteSurfaceI18n } from "../../lib/i18n-write-surface";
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
 * Role grant/revoke on `useWriteSurface`. Fail-closed validation; direct when the wallet can call (simulated
 * first, no gas override); a stored proposal draft (target `accessManager` / `communityRegistry`) when only the
 * timelock can; otherwise disabled with the reason.
 */
export function RoleChangeForm({ communityId, source, action, accessManager, context, onDone, initial }: Props) {
  const t = getRolesI18n();
  const ws = getWriteSurfaceI18n();
  const [roleKey, setRoleKey] = useState(initial?.roleKey ?? (source === "access" ? "3" : COMMUNITY_ROLE_HASHES.moderator));
  const reasonId = useId();
  const surfaceId = useId();
  const [holder, setHolder] = useState(initial?.account ?? "");
  const [delay, setDelay] = useState("0");
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [fallback, setFallback] = useState<{ target: string; calldata: string; draftSaved: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const functionName =
    source === "access" ? (action === "grant" ? "grantRole" : "revokeRole") : action === "grant" ? "grantCommunityRole" : "revokeCommunityRole";
  const writer = useWriteSurface({
    communityId,
    targetId: source === "access" ? "accessManager" : "communityRegistry",
    target: source === "access" ? accessManager : undefined,
    accessManager,
    functionName,
    // CommunityRegistry authorizes grant/revokeCommunityRole through communityAdmins, not the AccessManager.
    authority: source === "access" ? "accessManager" : "communityAdmin",
  });
  const { surface } = writer;
  const abi: Abi = getTargetAbi(source === "access" ? "accessManager" : "communityRegistry");

  const assessment = assessRoleChange({ source, action, roleKey, account: holder }, context);
  const reason = !assessment.ok
    ? { unknownRole: t.errUnknownRole, invalidAccount: holder ? t.errInvalidAccount : "", lastAdmin: t.errLastAdmin }[assessment.reason]
    : "";
  const call = (() => {
    if (!assessment.ok) return null;
    if (source === "access") {
      const delaySeconds = Math.max(0, Number(delay) || 0);
      return action === "grant"
        ? { functionName, args: [BigInt(roleKey), holder, delaySeconds] }
        : { functionName, args: [BigInt(roleKey), holder] };
    }
    return { functionName, args: [BigInt(communityId), holder, roleKey] };
  })();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setStatus(null);
    setFallback(null);
    if (!assessment.ok || !call || surface.kind === "disabled") return;
    if (assessment.needsConfirmation && !confirmed) {
      setStatus({ kind: "error", text: t.confirmProtected });
      return;
    }
    const summary = `${action === "grant" ? t.summaryGrant : t.summaryRevoke} ${roleKey} → ${holder}`;
    if (surface.kind === "proposal") {
      const draftSaved = writer.prepareProposal(call.args, summary);
      const calldata = encodeFunctionData({ abi, functionName: call.functionName, args: call.args } as never);
      setStatus({ kind: draftSaved ? "ok" : "error", text: draftSaved ? t.governanceHint : ws.moduleUnavailable });
      setFallback({ target: writer.target ?? "", calldata, draftSaved });
      return;
    }
    setBusy(true);
    setStatus({ kind: "info", text: ws.simulating });
    try {
      const phaseText = { simulating: ws.simulating, awaiting_signature: ws.awaitingSignature, confirming: ws.confirming };
      const { txHash } = await writer.execute(call.args, { onPhase: (phase) => setStatus({ kind: "info", text: phaseText[phase] }) });
      setStatus({ kind: "ok", text: `${t.sent} ${txHash}` });
      onDone?.();
    } catch (error) {
      setStatus({ kind: "error", text: `${t.simulationFailed} ${error instanceof Error ? error.message : String(error)}` });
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
          <Select value={roleKey} onChange={(e) => setRoleKey(e.target.value)}>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">{t.accountLabel}</span>
          <Input className="font-mono" value={holder} placeholder="0x…" aria-invalid={reason ? true : undefined} aria-describedby={reason ? reasonId : undefined} onChange={(e) => setHolder(e.target.value.trim())} />
        </label>
        {source === "access" && action === "grant" ? (
          <label className="space-y-1 text-sm">
            <span className="font-medium">{t.delayLabel}</span>
            <Input value={delay} inputMode="numeric" onChange={(e) => setDelay(e.target.value)} />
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
      <p id={surfaceId} className="text-xs text-muted-foreground" data-testid="role-write-surface">
        {describeWriteSurface(surface, { functionName })}
      </p>
      <Button type="submit" busy={busy} disabled={!assessment.ok || surface.kind === "disabled"} aria-describedby={surfaceId}>
        {action === "grant" ? t.grant : t.revoke}
      </Button>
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
