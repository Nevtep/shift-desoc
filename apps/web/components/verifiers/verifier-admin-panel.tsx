"use client";

import { useEffect, useMemo, useState } from "react";

import { txExplorerUrl } from "../../lib/engagements/explorer";
import { getI18n } from "../../lib/i18n";
import {
  buildVerifierCall,
  computeVerifierDiff,
  describeVerifierCall,
  explainVerifierRevert,
  panelShortfall,
  parseAddressInput,
  validateReason,
  type AddressEntry,
  type VerifierAdminAction,
  type VerifierElectionCall
} from "../../lib/verifiers/admin";
import { shortAddress, type VerifierRosterItem } from "../../lib/verifiers/roster";
import { Button } from "../ui/button";

export type DirectAuthorityStatus = "unknown" | "verified" | "delayed" | "unauthorized" | "unavailable";

export type VerifierAdminAuthority = Record<
  "setVerifierSet" | "adjustVerifierPower" | "banVerifiers" | "unbanVerifier",
  DirectAuthorityStatus
>;

export type VerifierAdminPanelProps = {
  roster: VerifierRosterItem[];
  /** Largest panel size among active Valuable Actions; null when unknown. */
  requiredVerifiers: number | null;
  authority: VerifierAdminAuthority;
  chainId: number;
  /** Sends the call (simulate, sign, wait for the receipt); rejects with the wallet/revert error. */
  execute: (call: VerifierElectionCall) => Promise<{ txHash: string }>;
  /**
   * Governance path for wallets that cannot call directly. `prepare` stores the call as a proposal draft
   * (false when storage is unavailable); `available` is false when the community has no governor.
   */
  proposal?: {
    available: boolean;
    href: string;
    prepare: (call: VerifierElectionCall, summary: string) => boolean;
  };
};

type Feedback = { kind: "sending" } | { kind: "proposal"; href: string } | { kind: "confirmed"; txHash: string } | { kind: "error"; message: string } | null;

/** `seenTx` is the roster's last event for the address when it was added; undefined when it had none. */
type PendingAddition = { address: string; power: bigint; seenTx: string | undefined };

const parsePower = (value: string): bigint | null => (/^\d+$/.test(value.trim()) ? BigInt(value.trim()) : null);

export function VerifierAdminPanel({ roster, requiredVerifiers, authority, chainId, execute, proposal }: VerifierAdminPanelProps) {
  const t = getI18n().verifiers.admin;
  const active = useMemo(() => roster.filter((r) => r.status === "ACTIVE"), [roster]);
  const banned = useMemo(() => roster.filter((r) => r.status === "BANNED"), [roster]);

  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);

  const [powerInputs, setPowerInputs] = useState<Record<string, string>>({});
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [added, setAdded] = useState<PendingAddition[]>([]);
  const [pasteText, setPasteText] = useState("");
  const [defaultPower, setDefaultPower] = useState("100");
  const [entries, setEntries] = useState<AddressEntry[]>([]);
  const [confirmRemoval, setConfirmRemoval] = useState(false);

  const current = useMemo(() => active.map((r) => ({ address: r.verifier.toLowerCase(), power: BigInt(r.power) })), [active]);
  const lastEventTx = useMemo(() => new Map(roster.map((r) => [r.verifier.toLowerCase(), r.lastEventTxHash])), [roster]);
  // The pending edits survive a confirmed transaction: until the roster refreshes, dropping them would
  // leave a just-added verifier out of the next full-set call. Once the roster shows an edit, forget it.
  // A newer event for an added address also counts: it may have joined and been revoked between refreshes.
  useEffect(() => {
    const listed = new Set(current.map((r) => r.address));
    const isPending = (r: PendingAddition) => !listed.has(r.address) && lastEventTx.get(r.address) === r.seenTx;
    setAdded((prev) => (prev.every(isPending) ? prev : prev.filter(isPending)));
    setRemoved((prev) => ([...prev].some((a) => !listed.has(a)) ? new Set([...prev].filter((a) => listed.has(a))) : prev));
  }, [current, lastEventTx]);
  const desired = useMemo(
    () => [...current.filter((r) => !removed.has(r.address)), ...added],
    [current, removed, added]
  );
  const diff = useMemo(() => computeVerifierDiff(current, desired), [current, desired]);
  const shortfall = panelShortfall(diff.resultingCount, requiredVerifiers);

  const send = async (action: VerifierAdminAction) => {
    const reasonProblem = validateReason(reason);
    if (reasonProblem) {
      setReasonError(reasonProblem === "required" ? t.reasonRequired : t.reasonTooLong);
      return;
    }
    setReasonError(null);
    let call: VerifierElectionCall;
    try {
      call = buildVerifierCall({ ...action, reason } as VerifierAdminAction);
    } catch (err) {
      setFeedback({ kind: "error", message: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (authority[call.functionName] !== "verified") {
      // Not directly authorized: hand the exact call to the governance proposal builder.
      const saved = proposal?.available && proposal.prepare(call, describeVerifierCall(call, diff));
      setFeedback(saved && proposal ? { kind: "proposal", href: proposal.href } : { kind: "error", message: t.proposalFailed });
      return;
    }
    setFeedback({ kind: "sending" });
    try {
      const { txHash } = await execute(call);
      setFeedback({ kind: "confirmed", txHash });
    } catch (err) {
      setFeedback({ kind: "error", message: explainVerifierRevert(err) });
    }
  };

  const governance = proposal?.available === true;
  const direct = (fn: keyof VerifierAdminAuthority) => authority[fn] === "verified";
  const can = (fn: keyof VerifierAdminAuthority) => direct(fn) || (governance && authority[fn] !== "unknown");
  const blockedReason = (fn: keyof VerifierAdminAuthority) => {
    const status = authority[fn];
    return status === "verified" ? null : t.authority[status];
  };
  const busy = feedback?.kind === "sending";

  const addPasted = () => {
    const parsed = parseAddressInput(pasteText, {
      existing: new Set([...current.map((r) => r.address), ...added.map((r) => r.address)]),
      banned: new Set(banned.map((r) => r.verifier.toLowerCase()))
    });
    setEntries(parsed.entries);
    const power = parsePower(defaultPower);
    if (power === null || power <= 0n) return;
    setAdded((prev) => [...prev, ...parsed.okAddresses.map((address) => ({ address, power, seenTx: lastEventTx.get(address.toLowerCase()) }))]);
    setPasteText("");
  };

  const removalList = diff.removed.join(", ");
  const applyDisabled =
    busy || !can("setVerifierSet") || !diff.hasChanges || desired.length === 0 || (diff.removed.length > 0 && !confirmRemoval);

  return (
    <section className="card space-y-5" aria-label="verifier-admin-panel">
      <header className="space-y-1">
        <h2 className="text-xl font-semibold text-primary">{t.title}</h2>
        <p className="text-sm text-muted-foreground">{t.intro}</p>
      </header>

      <div className="space-y-1">
        <label className="text-sm font-semibold" htmlFor="verifier-reason">
          {t.reasonLabel}
        </label>
        <input
          id="verifier-reason"
          className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={400}
        />
        <p className="text-xs text-muted-foreground">{t.reasonHint}</p>
        {reasonError ? <p role="alert" className="text-sm text-red-700">{reasonError}</p> : null}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[40rem] text-left text-sm">
          <tbody>
            {[...active, ...banned].map((row) => {
              const address = row.verifier.toLowerCase();
              const isBanned = row.status === "BANNED";
              const isRemoved = removed.has(address);
              const input = powerInputs[address] ?? row.power;
              return (
                <tr key={address} data-testid={`verifier-row-${row.verifier}`} className="border-t border-border align-top">
                  <td className="py-2 pr-3 font-mono text-xs" title={row.verifier}>
                    {shortAddress(row.verifier)}
                  </td>
                  <td className="py-2 pr-3">
                    {isBanned ? (
                      <span className="text-xs text-muted-foreground">{t.unbanHint}</span>
                    ) : (
                      <input
                        aria-label={t.newPower}
                        className="h-9 w-24 rounded-lg border border-border bg-background px-2 text-sm"
                        value={input}
                        onChange={(e) => setPowerInputs((p) => ({ ...p, [address]: e.target.value }))}
                        inputMode="numeric"
                      />
                    )}
                  </td>
                  <td className="py-2">
                    <div className="flex flex-wrap gap-2">
                      {isBanned ? (
                        <ActionButton
                          label={t.unban}
                          disabled={busy || !can("unbanVerifier")}
                          onClick={() => void send({ kind: "unban", address: row.verifier, reason })}
                        />
                      ) : (
                        <>
                          <ActionButton
                            label={t.changePower}
                            disabled={busy || !can("adjustVerifierPower") || parsePower(input) === null || BigInt(parsePower(input) ?? 0) <= 0n}
                            onClick={() => void send({ kind: "adjust", address: row.verifier, power: parsePower(input) ?? 0n, reason })}
                          />
                          <ActionButton
                            label={t.revoke}
                            title={t.revokeHint}
                            disabled={busy || !can("adjustVerifierPower")}
                            onClick={() => void send({ kind: "revoke", address: row.verifier, reason })}
                          />
                          <ActionButton
                            label={t.ban}
                            disabled={busy || !can("banVerifiers")}
                            onClick={() => void send({ kind: "ban", addresses: [row.verifier], reason })}
                          />
                          <ActionButton
                            label={isRemoved ? t.keepInSet : t.removeFromSet}
                            disabled={busy || !can("setVerifierSet")}
                            onClick={() =>
                              setRemoved((prev) => {
                                const next = new Set(prev);
                                if (next.has(address)) next.delete(address);
                                else next.add(address);
                                setConfirmRemoval(false);
                                return next;
                              })
                            }
                          />
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {(["setVerifierSet", "adjustVerifierPower", "banVerifiers", "unbanVerifier"] as const)
        .filter((fn) => !can(fn))
        .slice(0, 1)
        .map((fn) => (
          <p key={fn} role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            {blockedReason(fn)}
          </p>
        ))}

      <div className="space-y-3 border-t border-border pt-4">
        <h3 className="text-base font-semibold">{t.editorTitle}</h3>
        <p className="text-xs text-muted-foreground">{t.editorHint}</p>
        <div className="grid gap-3 md:grid-cols-[1fr_8rem_auto] md:items-end">
          <div className="space-y-1">
            <label className="text-sm font-semibold" htmlFor="verifier-addresses">
              {t.addresses}
            </label>
            <textarea
              id="verifier-addresses"
              className="min-h-20 w-full rounded-xl border border-border bg-background p-2 font-mono text-xs"
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">{t.addressesHint}</p>
          </div>
          <div className="space-y-1">
            <label className="text-sm font-semibold" htmlFor="verifier-default-power">
              {t.defaultPower}
            </label>
            <input
              id="verifier-default-power"
              className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
              value={defaultPower}
              onChange={(e) => setDefaultPower(e.target.value)}
              inputMode="numeric"
            />
          </div>
          <button type="button" className="btn-outline" onClick={addPasted} disabled={!pasteText.trim()}>
            {t.addToSet}
          </button>
        </div>

        <ul className="space-y-1 text-sm text-red-700">
          {entries
            .filter((e) => e.status !== "ok")
            .map((e, i) => (
              <li key={`${e.raw}-${i}`}>{t.entry[e.status as Exclude<AddressEntry["status"], "ok">].replace("{a}", e.raw)}</li>
            ))}
        </ul>

        <div data-testid="verifier-diff" className="space-y-2">
          <h4 className="text-sm font-semibold">{t.diffTitle}</h4>
          <table className="w-full text-left text-sm">
            <tbody>
              {diff.rows.map((r) => (
                <tr key={r.address} className="border-t border-border">
                  <td className="py-1 pr-3 font-mono text-xs">{shortAddress(r.address)}</td>
                  <td className="py-1 pr-3">{t.kind[r.kind]}</td>
                  <td className="py-1">
                    {r.oldPower.toString()} → {r.newPower.toString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-sm">
            {t.totals.replace("{before}", diff.totalBefore.toString()).replace("{after}", diff.totalAfter.toString())}
          </p>
        </div>

        {desired.length === 0 ? <p className="text-sm text-red-700">{t.needsOne}</p> : null}
        {shortfall !== null ? (
          <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            {t.shortfall.replace("{have}", String(diff.resultingCount)).replace("{n}", String(shortfall))}
          </p>
        ) : null}

        {diff.removed.length > 0 ? (
          <div className="space-y-2">
            <p className="text-sm text-red-700">{t.removalWarning.replace("{list}", removalList)}</p>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={confirmRemoval} onChange={(e) => setConfirmRemoval(e.target.checked)} />
              <span>{t.removalConfirm.replace("{list}", removalList)}</span>
            </label>
          </div>
        ) : null}

        {!diff.hasChanges ? <p className="text-xs text-muted-foreground">{t.noChanges}</p> : null}
        <Button
 type="button"

 disabled={applyDisabled}
 onClick={() => void send({ kind: "setSet", set: desired, reason })}
 >
          {direct("setVerifierSet") || !governance ? t.apply : t.createProposal}
        </Button>
      </div>

      {feedback?.kind === "sending" ? <p className="text-sm text-muted-foreground">{t.sending}</p> : null}
      {feedback?.kind === "proposal" ? (
        <p role="status" className="text-sm text-emerald-700">
          {t.proposalReady}{" "}
          <a className="underline" href={feedback.href}>
            {t.openProposalBuilder}
          </a>
        </p>
      ) : null}
      {feedback?.kind === "error" ? <p role="alert" className="text-sm text-red-700">{feedback.message}</p> : null}
      {feedback?.kind === "confirmed" ? (
        <p role="status" className="text-sm text-emerald-700">
          {t.confirmed}{" "}
          <a className="underline" href={txExplorerUrl(chainId, feedback.txHash)} target="_blank" rel="noreferrer">
            {t.viewTx}
          </a>
        </p>
      ) : null}
    </section>
  );
}

function ActionButton({
  label,
  onClick,
  disabled,
  title
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button type="button" className="btn-outline text-xs" onClick={onClick} disabled={disabled} title={title}>
      {label}
    </button>
  );
}
