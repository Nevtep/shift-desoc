import type { Address, Hex } from "viem";

import type { PreflightRow } from "./preflight";
import {
  buildPayActions,
  buildRedeemAction,
  buildRouterWithdrawAction,
  buildVaultAction,
  type SafeWrapReader,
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

function address(value: string, label: string): Address {
  const v = value.trim();
  if (!ADDRESS_RE.test(v)) throw new Error(`${label}: expected a 0x address`);
  return v as Address;
}

function amountOf(value: string, label = "Amount"): bigint {
  const v = value.trim();
  if (!/^\d+$/.test(v) || BigInt(v) === 0n) throw new Error(`${label}: expected a positive integer in base units`);
  return BigInt(v);
}

export async function assembleSpend(reader: SafeWrapReader, form: SpendForm, ctx: SpendContext): Promise<AssembledSpend> {
  const spendRows = (actions: TreasuryAction[], spendOf: (a: TreasuryAction, index: number) => PreflightRow["spend"]): PreflightRow[] =>
    actions.filter((a) => a.kind === "spend").map((a, index) => ({ inner: a.inner as { to: Address; data: Hex }, spend: spendOf(a, index) }));

  switch (form.template) {
    case "pay":
    case "payNew":
    case "offramp": {
      const token = address(form.token, "Token");
      const rows = form.rows.map((r, i) => ({ to: address(r.to, `Recipient ${i + 1}`), amount: amountOf(r.amount, `Amount ${i + 1}`) }));
      const newDestinations = form.template === "payNew" ? [...new Map(rows.map((r) => [r.to.toLowerCase(), r.to])).values()] : [];
      const actions = await buildPayActions(reader, { adapter: ctx.adapter, token, rows, newDestinations });
      return {
        actions,
        rows: spendRows(actions, (_a, i) => ({ token, amount: rows[i].amount, recipient: rows[i].to })),
        pendingDestinations: newDestinations,
      };
    }
    case "redeem": {
      if (!ctx.communityToken) throw new Error("This community has no community token module");
      const amount = amountOf(form.amount);
      const action = await buildRedeemAction(reader, { communityToken: ctx.communityToken, amount });
      return { actions: [action], rows: spendRows([action], () => ({ token: ctx.communityToken as Address, amount })), pendingDestinations: [] };
    }
    case "router": {
      if (!ctx.router) throw new Error("This community has no revenue router module");
      const token = address(form.token, "Token");
      const action = await buildRouterWithdrawAction(reader, { router: ctx.router, token, amount: amountOf(form.amount), safe: ctx.safe });
      return { actions: [action], rows: spendRows([action], () => undefined), pendingDestinations: [] };
    }
    case "vault": {
      const adapter = address(form.vaultAdapter, "Vault adapter");
      const token = address(form.token, "Token");
      const amount = amountOf(form.amount);
      const action =
        form.vaultMode === "deposit"
          ? await buildVaultAction(reader, { mode: "deposit", adapter, token, amount, params: "0x" })
          : await buildVaultAction(reader, { mode: "withdraw", adapter, token, amount, to: ctx.safe, params: "0x" });
      return { actions: [action], rows: spendRows([action], () => (form.vaultMode === "deposit" ? { token, amount } : undefined)), pendingDestinations: [] };
    }
  }
}
