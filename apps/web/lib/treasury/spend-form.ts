import type { Address, Hex } from "viem";

import { TreasuryFormError, type TreasuryFormField } from "./errors";
import { formatAmount } from "./format";
import type { PreflightRow } from "./preflight";
import {
  buildPayActions,
  buildRedeemAction,
  buildRouterWithdrawAction,
  buildVaultAction,
  type SafeWrapReader,
  type SummaryLabels,
  type SummaryTemplates,
  type TreasuryAction,
} from "./spend-builder";

export type SpendTemplate = "pay" | "payNew" | "offramp" | "redeem" | "router" | "vault";

export type SpendForm = {
  template: SpendTemplate;
  token: string;
  rows: Array<{ to: string; amount: string }>;
  amount: string;
  vaultAdapter: string;
  vaultMode: "deposit" | "withdraw";
};

export type SpendContext = {
  safe: Address;
  adapter: Address;
  communityToken?: Address | null;
  router?: Address | null;
  /** Default token of the off-ramp template. */
  usdc?: Address | null;
  /** Locale templates for the summaries saved into the draft (default English). */
  summaries?: SummaryTemplates;
  /** Decimals/symbol of a token, `null` when unknown (raw base units are then shown, never guessed). */
  tokenMeta?: (token: Address) => Promise<{ decimals: number; symbol: string | null } | null>;
};

export function emptySpendForm(template: SpendTemplate, ctx: SpendContext): SpendForm {
  return {
    template,
    token: template === "offramp" ? ctx.usdc ?? "" : template === "redeem" ? ctx.communityToken ?? "" : "",
    rows: [{ to: "", amount: "" }],
    amount: "",
    vaultAdapter: "",
    vaultMode: "deposit",
  };
}

export type AssembledSpend = {
  actions: TreasuryAction[];
  /** Rows the guard will see (Safe executions only; the allowlist action is a direct governance call). */
  rows: PreflightRow[];
  pendingDestinations: Address[];
};

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function address(value: string, field: TreasuryFormField, n?: number): Address {
  const v = value.trim();
  if (!ADDRESS_RE.test(v)) throw new TreasuryFormError("addressExpected", { field, n });
  return v as Address;
}

function amountOf(value: string, field: TreasuryFormField = "amount", n?: number): bigint {
  const v = value.trim();
  if (!/^\d+$/.test(v) || BigInt(v) === 0n) throw new TreasuryFormError("amountInvalid", { field, n });
  return BigInt(v);
}

async function summaryLabels(ctx: SpendContext, tokens: readonly Address[]): Promise<SummaryLabels> {
  const meta = new Map<string, { decimals: number; symbol: string | null }>();
  if (ctx.tokenMeta) {
    await Promise.all(
      [...new Set(tokens.map((t) => t.toLowerCase()))].map(async (key) => {
        const found = await ctx.tokenMeta?.(key as Address).catch(() => null);
        if (found) meta.set(key, found);
      })
    );
  }
  return {
    summaries: ctx.summaries,
    format: (token, amount) => {
      const m = meta.get(token.toLowerCase());
      return m ? formatAmount(amount, m.decimals, m.symbol) : amount.toString();
    },
  };
}

export async function assembleSpend(reader: SafeWrapReader, form: SpendForm, ctx: SpendContext): Promise<AssembledSpend> {
  const spendRows = (actions: TreasuryAction[], spendOf: (a: TreasuryAction, index: number) => PreflightRow["spend"]): PreflightRow[] =>
    actions.filter((a) => a.kind === "spend").map((a, index) => ({ inner: a.inner as { to: Address; data: Hex }, spend: spendOf(a, index) }));

  switch (form.template) {
    case "pay":
    case "payNew":
    case "offramp": {
      const token = address(form.token, "token");
      const rows = form.rows.map((r, i) => ({ to: address(r.to, "recipient", i + 1), amount: amountOf(r.amount, "amount", i + 1) }));
      const newDestinations = form.template === "payNew" ? [...new Map(rows.map((r) => [r.to.toLowerCase(), r.to])).values()] : [];
      const actions = await buildPayActions(reader, { adapter: ctx.adapter, token, rows, newDestinations, labels: await summaryLabels(ctx, [token]) });
      return {
        actions,
        rows: spendRows(actions, (_a, i) => ({ token, amount: rows[i].amount, recipient: rows[i].to })),
        pendingDestinations: newDestinations,
      };
    }
    case "redeem": {
      if (!ctx.communityToken) throw new TreasuryFormError("noCommunityToken");
      const amount = amountOf(form.amount);
      const action = await buildRedeemAction(reader, { communityToken: ctx.communityToken, amount, labels: await summaryLabels(ctx, [ctx.communityToken]) });
      return { actions: [action], rows: spendRows([action], () => ({ token: ctx.communityToken as Address, amount })), pendingDestinations: [] };
    }
    case "router": {
      if (!ctx.router) throw new TreasuryFormError("noRouter");
      const token = address(form.token, "token");
      const action = await buildRouterWithdrawAction(reader, { router: ctx.router, token, amount: amountOf(form.amount), safe: ctx.safe, labels: await summaryLabels(ctx, [token]) });
      return { actions: [action], rows: spendRows([action], () => undefined), pendingDestinations: [] };
    }
    case "vault": {
      const adapter = address(form.vaultAdapter, "vaultAdapter");
      const token = address(form.token, "token");
      const amount = amountOf(form.amount);
      const labels = await summaryLabels(ctx, [token]);
      const action =
        form.vaultMode === "deposit"
          ? await buildVaultAction(reader, { mode: "deposit", adapter, token, amount, params: "0x", labels })
          : await buildVaultAction(reader, { mode: "withdraw", adapter, token, amount, to: ctx.safe, params: "0x", labels });
      return { actions: [action], rows: spendRows([action], () => (form.vaultMode === "deposit" ? { token, amount } : undefined)), pendingDestinations: [] };
    }
  }
}
