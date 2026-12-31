"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import { useWriteContract } from "../../hooks/useWriteContract";
import { FINISH_ASSIGNMENT_ABI } from "../../lib/engagements/jury-abi";
import { juryErrorText } from "../../lib/engagements/jury-draw";
import type { JuryRequest, JuryWaitState } from "../../lib/engagements/jury-progress";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { Button } from "../ui/button";

/** The jury (or the panel of an appeal) has not arrived yet: what is happening and whether anybody has to do something. */
export function JuryWait({ wait, request, onAssigned }: { wait: JuryWaitState; request: JuryRequest | null; onAssigned: () => void }) {
  const t = getEngagementsUiI18n().juryStatus;
  if (wait === "numberReceived" && request) return <FinishAssignment request={request} onAssigned={onAssigned} />;
  return (
    <p role="status" className={wait === "late" ? "text-amber-600" : "text-muted-foreground"}>
      {wait === "late" ? t.late : t.waiting}
    </p>
  );
}

/**
 * The number arrived and its answer could not assign the jury, so anyone can repeat that step in the provider that
 * got the request. Offered only while the contract would accept it.
 */
function FinishAssignment({ request, onAssigned }: { request: JuryRequest; onAssigned: () => void }) {
  const t = getEngagementsUiI18n().juryStatus;
  const errors = getEngagementsUiI18n().juryErrors;
  const client = usePublicClient();
  const chainId = useChainId();
  const { address, status } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const call = { address: request.randomness, abi: FINISH_ASSIGNMENT_ABI, functionName: "finishAssignment", args: [request.requestId] } as const;
  const accepted = useQuery({
    queryKey: ["finish-assignment", chainId, request.randomness, request.requestId.toString(), address ?? null],
    queryFn: async () => {
      await client!.simulateContract({ ...call, account: address });
      return true;
    },
    enabled: Boolean(client) && !done,
    refetchInterval: 15_000,
    retry: false,
  });

  async function finish() {
    if (!client || !address) return;
    setError(null);
    setBusy(true);
    try {
      await client.simulateContract({ ...call, account: address });
      const hash = await writeContractAsync(call);
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(t.reverted);
      setDone(true);
      onAssigned();
    } catch (cause) {
      setError(juryErrorText(cause, errors));
    } finally {
      setBusy(false);
    }
  }

  if (done) return <p role="status" className="text-emerald-600">{t.recovered}</p>;
  return (
    <div className="space-y-2">
      <p role="status">{t.numberReceived}</p>
      {accepted.isSuccess ? (
        <>
          <p className="text-muted-foreground">{t.recoverHint}</p>
          <div className="flex flex-wrap items-center gap-3">
            <Button busy={busy} disabled={status !== "connected"} onClick={() => void finish()}>
              {busy ? t.recovering : t.recover}
            </Button>
            {status !== "connected" ? <span className="text-xs text-muted-foreground">{t.connectWallet}</span> : null}
          </div>
        </>
      ) : accepted.isError ? (
        <p className="text-muted-foreground">{t.notYet}</p>
      ) : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
