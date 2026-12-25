"use client";

import { useState } from "react";
import { useAccount, useChainId } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { MEMBERSHIP_TOKEN_ABI, useVotingPower } from "../../hooks/useVotingPower";
import { getVotingI18n } from "../../lib/i18n-voting";
import { assessDelegation, formatVotes, parseDelegatee } from "../../lib/voting/voting";
import { TxButton } from "../members/tx-button";
import { DelegationsPanel } from "./delegations-panel";
import { moduleReadFallback } from "../ui/module-read-notice";

export function VotingPowerPanel({ communityId }: { communityId: number }) {
  const t = getVotingI18n();
  const chainId = useChainId();
  const { address } = useAccount();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesRead;
  const token = modules?.membershipToken;
  const { data, isLoading, isError, refetch } = useVotingPower(token);
  const [other, setOther] = useState("");

  if (!address) return <p>{t.connect}</p>;
  const fallback = moduleReadFallback(modulesRead, token, <p role="alert">{t.missingToken}</p>);
  if (fallback) return <>{fallback}</>;
  if (isLoading || !data) return isError ? <p role="alert">{t.readError}</p> : <p>{t.loading}</p>;

  const state = assessDelegation(address, data.delegatee, data.balance);
  const statusLabel = state.status === "self" ? t.statusSelf : state.status === "other" ? t.statusOther : t.statusUndelegated;
  const parsed = parseDelegatee(other);
  const common = { address: token, abi: MEMBERSHIP_TOKEN_ABI, successLabel: t.success, failedLabel: t.failed, onDone: () => void refetch() };

  return (
    <div className="space-y-4" data-testid="voting-power">
      <p className="text-sm text-muted-foreground">{t.subtitle}</p>
      <dl className="grid gap-2 sm:grid-cols-3">
        <div><dt className="text-xs">{t.balance}</dt><dd className="font-mono">{formatVotes(data.balance, data.decimals)} {data.symbol}</dd></div>
        <div><dt className="text-xs">{t.votes}</dt><dd className="font-mono">{formatVotes(data.votes, data.decimals)}</dd></div>
        <div>
          <dt className="text-xs">{t.delegatee}</dt>
          <dd>{statusLabel}{state.status === "other" ? <span className="block font-mono text-xs break-all">{state.delegatee}</span> : null}</dd>
        </div>
      </dl>
      {state.needsAction ? <p role="alert" className="rounded-md border border-amber-400 p-2 text-sm">{t.warning}</p> : null}
      <div className="flex flex-wrap items-start gap-3">
        <TxButton {...common} functionName="delegate" args={[address]} label={t.delegateSelf} disabled={state.status === "self"} />
      </div>
      <div className="space-y-2">
        <label className="block text-sm">
          <span className="font-medium">{t.otherLabel}</span>
          <input className="mt-1 w-full rounded-md border px-2 py-1 font-mono" value={other} onChange={(e) => setOther(e.target.value)} />
        </label>
        {other && !parsed.ok ? <p role="alert" className="text-xs text-red-700">{t.invalidAddress}</p> : null}
        <TxButton {...common} functionName="delegate" args={[parsed.ok ? parsed.value : undefined]} label={t.delegateOther} disabled={!parsed.ok} />
      </div>
      <DelegationsPanel communityId={communityId} decimals={data.decimals} account={address} chainDelegatee={data.delegatee.toLowerCase() === "0x0000000000000000000000000000000000000000" ? null : data.delegatee} />
    </div>
  );
}
