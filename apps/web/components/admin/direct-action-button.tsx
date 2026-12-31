"use client";

import { useState } from "react";
import type { Abi } from "viem";

import { useWriteSurface, type WritePhase } from "../../hooks/useWriteSurface";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { describeWriteSurface, getWriteSurfaceI18n } from "../../lib/i18n-write-surface";
import { Button } from "../ui/button";

type Props = {
  communityId: number;
  target: string | undefined | null;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
  /** Native value for payable calls (e.g. the jury fee). */
  value?: bigint;
  label: string;
  disabled?: boolean;
  onDone?: () => void;
};

/**
 * One button for a call anyone (or any holder) may make: not `restricted` on-chain, so it always goes direct
 * from the connected wallet, simulated first. Restricted calls use `ModuleCallForm` instead.
 */
export function DirectActionButton({ communityId, target, abi, functionName, args, value, label, disabled, onDone }: Props) {
  const writer = useWriteSurface({ communityId, target: target ?? undefined, abi, functionName, unrestricted: true });
  const [phase, setPhase] = useState<WritePhase | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const ws = getWriteSurfaceI18n();
  const common = getEconomyI18n().common;
  const blocked = writer.surface.kind !== "direct";

  async function run() {
    setMessage(null);
    try {
      const { txHash } = await writer.execute(args, { value, waitForReceipt: true, onPhase: setPhase });
      setMessage({ kind: "ok", text: `${common.success} ${txHash}` });
      onDone?.();
    } catch (error) {
      setMessage({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setPhase(null);
    }
  }

  return (
    <div className="space-y-1">
      <Button type="button" busy={phase !== null} disabled={disabled || blocked || phase !== null} onClick={() => void run()}>
        {label}
      </Button>
      {blocked && writer.surface.kind === "disabled" ? (
        <p className="text-xs text-muted-foreground">{describeWriteSurface(writer.surface, { functionName })}</p>
      ) : null}
      {phase ? <p role="status">{{ simulating: ws.simulating, awaiting_signature: ws.awaitingSignature, confirming: ws.confirming }[phase]}</p> : null}
      {message ? (
        <p role={message.kind === "ok" ? "status" : "alert"} className={message.kind === "ok" ? "text-sm text-green-700" : "text-sm text-red-700"}>
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
