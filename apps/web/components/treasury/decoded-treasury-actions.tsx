"use client";

import type { Address, Hex } from "viem";

import type { AppLocale } from "../../lib/i18n";
import { fillTemplate } from "../../lib/i18n-economy-treasury";
import { getTreasurySpendI18n } from "../../lib/i18n-treasury-spend";
import { decodeTreasuryAction, projectWindowUsage, type DecodeContext, type DecodedTreasuryAction } from "../../lib/treasury/decode";
import type { WindowState } from "../../lib/treasury/limits";

type Tr = ReturnType<typeof getTreasurySpendI18n>["detail"];

function describe(a: DecodedTreasuryAction, t: Tr): string {
  switch (a.kind) {
    case "pay":
      return fillTemplate(t.pay, { amount: a.amount.toString(), token: a.token, to: a.to });
    case "redeem":
      return fillTemplate(t.redeem, { amount: a.amount.toString() });
    case "routerWithdraw":
      return fillTemplate(t.routerWithdraw, { amount: a.amount.toString(), token: a.token, to: a.to });
    case "vaultDeposit":
      return fillTemplate(t.vaultDeposit, { amount: a.amount.toString(), token: a.token, adapter: a.adapter });
    case "vaultWithdraw":
      return fillTemplate(t.vaultWithdraw, { amount: a.amount.toString(), token: a.token, adapter: a.adapter, to: a.to });
    case "allowDestination":
      return fillTemplate(a.allowed ? t.allowDestination : t.blockDestination, { destination: a.destination });
    case "unpause":
      return t.unpause;
    case "announceAdminOp":
      return fillTemplate(t.announceAdminOp, { hash: a.opHash });
    case "cancelAdminOp":
      return fillTemplate(t.cancelAdminOp, { hash: a.opHash });
    case "safeCall":
      return fillTemplate(t.safeCall, { to: a.to, selector: a.selector });
    case "unknown":
      return fillTemplate(t.unknown, { to: a.target });
  }
}

/** SHI-248 S8: proposal detail view of treasury actions (decoded token, recipient, amount, resulting window usage when active). */
export function DecodedTreasuryActions({
  actions,
  ctx,
  window,
  windowToken = null,
  executedHref,
  locale,
}: {
  actions: ReadonlyArray<{ target: Address; data: Hex }>;
  ctx: DecodeContext;
  window: WindowState | null;
  /** Token the window belongs to: only its outflows count toward the projection. */
  windowToken?: Address | null;
  /** Explorer link of the executed spend (indexer `SpendExecuted`/Safe event), once executed. */
  executedHref: string | null;
  locale?: AppLocale;
}) {
  const t = getTreasurySpendI18n(locale ?? "en").detail;
  let running = 0n;
  return (
    <section className="card-tight space-y-2 text-sm" aria-label={t.title}>
      <h3 className="font-semibold">{t.title}</h3>
      <ol className="list-decimal space-y-1 pl-5">
        {actions.map((action, i) => {
          const decoded = decodeTreasuryAction(action, ctx);
          // Only payments of the window's token count: other tokens have their own windows and a redemption carries no token.
          const amount = decoded.kind === "pay" && windowToken && decoded.token.toLowerCase() === windowToken.toLowerCase() ? decoded.amount : null;
          if (amount !== null) running += amount;
          const projection = amount !== null && window ? projectWindowUsage(window, running) : null;
          return (
            <li key={i}>
              <span>{describe(decoded, t)}</span>
              {projection ? (
                <p>
                  {fillTemplate(t.windowUsage, { spent: projection.resultingSpent.toString(), cap: projection.cap.toString() })}
                  {projection.exceeds ? ` (${t.windowExceeds})` : ""}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
      {executedHref ? (
        <a className="underline" href={executedHref} target="_blank" rel="noreferrer">
          {t.executedLink}
        </a>
      ) : null}
    </section>
  );
}
