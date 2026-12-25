"use client";

import { useState } from "react";
import type { Abi } from "viem";
import { useWriteContract } from "../../hooks/useWriteContract";

type Props = {
  address?: string;
  abi: Abi;
  functionName: string;
  args: unknown[];
  label: string;
  successLabel: string;
  failedLabel: string;
  disabled?: boolean;
  className?: string;
  onDone?: (hash: string) => void;
};

/** One self-service contract write (the contract enforces who may call it). */
export function TxButton({ address, abi, functionName, args, label, successLabel, failedLabel, disabled, className, onDone }: Props) {
  const { writeContractAsync } = useWriteContract();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function run() {
    if (!address) return;
    setBusy(true);
    setMessage(null);
    try {
      const hash = await writeContractAsync({ address: address as `0x${string}`, abi, functionName, args } as never);
      setMessage({ ok: true, text: `${successLabel} ${hash}` });
      onDone?.(String(hash));
    } catch (error) {
      const short = (error as { shortMessage?: string })?.shortMessage;
      setMessage({ ok: false, text: `${failedLabel} ${short ?? (error instanceof Error ? error.message : String(error))}` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-col gap-1">
      <button type="button" className={className ?? "btn-primary"} disabled={disabled || busy || !address} onClick={() => void run()}>
        {label}
      </button>
      {message ? (
        <span role={message.ok ? "status" : "alert"} className={message.ok ? "text-xs text-green-700" : "text-xs text-red-700"}>
          {message.text}
        </span>
      ) : null}
    </span>
  );
}
