"use client";

import { useDelegations } from "../../hooks/useDelegations";
import { getHistoryI18n } from "../../lib/i18n-history";
import { delegationLag } from "../../lib/voting/delegations";
import { formatVotes } from "../../lib/voting/voting";

type Props = {
  communityId: number;
  decimals?: number;
  /** Connected account and its on-chain delegatee, to flag indexer lag. */
  account?: string;
  chainDelegatee?: string | null;
};

export function DelegationsPanel({ communityId, decimals = 18, account, chainDelegatee = null }: Props) {
  const t = getHistoryI18n();
  const { data, isLoading, isError } = useDelegations(communityId);
  const indexed = account ? data?.delegations.find((d) => d.delegator.toLowerCase() === account.toLowerCase())?.delegatee ?? null : null;
  const lag = account && data ? delegationLag(chainDelegatee, indexed) : "in_sync";
  return (
    <section className="card-tight space-y-2 overflow-x-auto" aria-labelledby="delegations-title">
      <h2 id="delegations-title" className="text-lg font-semibold">{t.delegationsTitle}</h2>
      <p className="text-xs text-muted-foreground">{t.delegationsHint}</p>
      {isLoading ? <p>{t.loading}</p> : null}
      {isError ? <p role="alert">{t.unavailable}</p> : null}
      {lag !== "in_sync" ? <p role="status" className="text-sm">{lag === "lagging" ? t.lagging : t.notIndexed}</p> : null}
      {data && data.votes.length === 0 ? <p>{t.delegatesEmpty}</p> : null}
      {data && data.votes.length > 0 ? (
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th scope="col" className="text-left">{t.colDelegate}</th>
              <th scope="col" className="text-left">{t.colVotes}</th>
            </tr>
          </thead>
          <tbody>
            {data.votes.map((v) => (
              <tr key={v.delegate}>
                <td className="font-mono break-all">{v.delegate}</td>
                <td className="font-mono">{formatVotes(BigInt(v.votes), decimals)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
