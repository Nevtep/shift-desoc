"use client";

import { useParamHistory } from "../../hooks/useParamHistory";
import { getHistoryI18n } from "../../lib/i18n-history";
import { shortKey } from "../../lib/params/history";

export function ParamHistoryPanel({ communityId }: { communityId: number }) {
  const t = getHistoryI18n();
  const { items, isLoading, isError } = useParamHistory(communityId);
  return (
    <section className="card-tight space-y-2 overflow-x-auto" aria-labelledby="param-history-title">
      <h2 id="param-history-title" className="text-lg font-semibold">{t.paramsTitle}</h2>
      <p className="text-xs text-muted-foreground">{t.paramsHint}</p>
      {isLoading ? <p>{t.loading}</p> : null}
      {isError ? <p role="alert">{t.unavailable}</p> : null}
      {!isLoading && !isError && items.length === 0 ? <p>{t.empty}</p> : null}
      {items.length > 0 ? (
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th scope="col" className="text-left">{t.colKey}</th>
              <th scope="col" className="text-left">{t.colValue}</th>
              <th scope="col" className="text-left">{t.colBlock}</th>
              <th scope="col" className="text-left">{t.colTx}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td className="font-mono">{shortKey(item.paramKey)}</td>
                <td className="font-mono break-all">{item.value}</td>
                <td>{item.blockNumber}</td>
                <td className="font-mono">{shortKey(item.txHash)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
