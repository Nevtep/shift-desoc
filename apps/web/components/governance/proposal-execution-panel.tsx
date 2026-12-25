"use client";

import { useCallback, useEffect, useState } from "react";
import { useAccount, usePublicClient } from "wagmi";

import { useWriteContract } from "../../hooks/useWriteContract";
import { COMMUNITY_MODULE_ABIS } from "../../hooks/useCommunityModules";
import { resolveExecutionAction, type ExecutionAction, type ProposalEnvelope } from "../../lib/governance/proposal-execution";
import { getI18n } from "../../lib/i18n";

type Props = {
  governorAddress?: `0x${string}`;
  onchainProposalId: bigint | null;
  /** Canonical OZ envelope (flat batch for binary, committed envelope for multi-choice); null fails closed. */
  envelope: ProposalEnvelope | null;
  onDone?: () => void;
};

/**
 * Queue / Execute through the community Governor only (never the TimelockController directly). Eligibility comes
 * from on-chain `state` and `proposalEta`; the envelope is verified against the proposal id before the wallet is
 * asked, and the call is simulated first (no fixed-gas fallback after a failed simulation).
 */
export function ProposalExecutionPanel({ governorAddress, onchainProposalId, envelope, onDone }: Props) {
  const t = getI18n().governance;
  const publicClient = usePublicClient();
  const { address, status } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const [action, setAction] = useState<ExecutionAction>({ kind: "unknown" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "ok"; text: string } | null>(null);

  const refresh = useCallback(async () => {
    if (!publicClient || !governorAddress || onchainProposalId === null) {
      setAction({ kind: "unknown" });
      return;
    }
    try {
      const [state, eta, block] = await Promise.all([
        publicClient.readContract({ address: governorAddress, abi: COMMUNITY_MODULE_ABIS.governor, functionName: "state", args: [onchainProposalId] } as any),
        publicClient.readContract({ address: governorAddress, abi: COMMUNITY_MODULE_ABIS.governor, functionName: "proposalEta", args: [onchainProposalId] } as any),
        publicClient.getBlock()
      ]);
      setAction(
        resolveExecutionAction({ state: Number(state), eta: BigInt(eta as bigint), nowSec: BigInt(block.timestamp) })
      );
    } catch {
      setAction({ kind: "unknown" });
    }
  }, [governorAddress, onchainProposalId, publicClient]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const send = useCallback(
    async (functionName: "queue" | "execute") => {
      if (!publicClient || !governorAddress || onchainProposalId === null || !address) return;
      setMessage(null);
      if (!envelope) {
        setMessage({ tone: "error", text: t.executionMissingData });
        return;
      }
      setBusy(true);
      try {
        const args = [envelope.targets, envelope.values, envelope.calldatas, envelope.descriptionHash] as const;
        const hashed = await publicClient.readContract({
          address: governorAddress,
          abi: COMMUNITY_MODULE_ABIS.governor,
          functionName: "hashProposal",
          args
        } as any);
        if (BigInt(hashed as bigint) !== onchainProposalId) {
          setMessage({ tone: "error", text: t.executionHashMismatch });
          return;
        }
        let request;
        try {
          ({ request } = await publicClient.simulateContract({
            address: governorAddress,
            abi: COMMUNITY_MODULE_ABIS.governor,
            functionName,
            args,
            account: address
          } as any));
        } catch (error) {
          setMessage({
            tone: "error",
            text: t.executionSimulationFailed.replace("{reason}", error instanceof Error ? error.message : String(error))
          });
          return;
        }
        const hash = await writeContractAsync(request as any);
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") {
          setMessage({ tone: "error", text: t.executionSimulationFailed.replace("{reason}", "reverted") });
          return;
        }
        setMessage({ tone: "ok", text: t.executionSent.replace("{hash}", hash) });
        await refresh();
        onDone?.();
      } catch (error) {
        // Rejected wallet prompt or RPC failure: nothing is reported as done.
        setMessage({ tone: "error", text: error instanceof Error ? error.message : String(error) });
      } finally {
        setBusy(false);
      }
    },
    [address, envelope, governorAddress, onDone, onchainProposalId, publicClient, refresh, t, writeContractAsync]
  );

  const connected = status === "connected";
  return (
    <div className="card space-y-3 text-sm" data-testid="proposal-execution-panel">
      <span className="font-medium">{t.executionPanelTitle}</span>
      {action.kind === "queue" || action.kind === "execute" ? (
        <button
          type="button"
          className="rounded bg-primary px-3 py-1.5 text-primary-foreground disabled:opacity-50"
          disabled={!connected || busy}
          onClick={() => void send(action.kind === "queue" ? "queue" : "execute")}
        >
          {action.kind === "queue" ? t.queueButton : t.executeButton}
        </button>
      ) : null}
      {action.kind === "wait" ? (
        <p className="text-muted-foreground">{t.executionWaitUntil.replace("{eta}", action.eta.toString())}</p>
      ) : null}
      {action.kind === "none" ? <p className="text-muted-foreground">{t.executionNone}</p> : null}
      {action.kind === "unknown" ? <p className="text-muted-foreground">{t.executionUnknown}</p> : null}
      {!connected && (action.kind === "queue" || action.kind === "execute") ? (
        <p className="text-xs text-muted-foreground">{t.executionConnect}</p>
      ) : null}
      {message ? (
        <p className={message.tone === "error" ? "text-destructive" : "text-emerald-600"} role="status">
          {message.text}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">{t.executionIndexerBehind}</p>
    </div>
  );
}
