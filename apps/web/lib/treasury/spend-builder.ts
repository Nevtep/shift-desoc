import { encodeFunctionData, type Abi, type Address, type Hex } from "viem";

import communityTokenArtifact from "../../abis/CommunityToken.json" assert { type: "json" };
import revenueRouterArtifact from "../../abis/RevenueRouter.json" assert { type: "json" };
import treasuryAdapterArtifact from "../../abis/TreasuryAdapter.json" assert { type: "json" };
import { fillTemplate } from "../i18n-economy-treasury";
import { getTreasurySpendI18n } from "../i18n-treasury-spend";
import { TreasuryFormError } from "./errors";
import vaultAdapterAbi from "./vault-adapter.abi.json" assert { type: "json" };

export type SummaryTemplates = ReturnType<typeof getTreasurySpendI18n>["summaries"];
/** Human amount of a token (decimals/symbol aware); the default shows raw base units. */
export type AmountFormat = (token: Address, amount: bigint) => string;
/** Locale templates and amount formatting for the summaries saved into the proposal draft. */
export type SummaryLabels = { summaries?: SummaryTemplates; format?: AmountFormat };

const defaultFormat: AmountFormat = (_token, amount) => amount.toString();
const tpl = (labels: SummaryLabels | undefined) => labels?.summaries ?? getTreasurySpendI18n("en").summaries;
const fmt = (labels: SummaryLabels | undefined) => labels?.format ?? defaultFormat;

/** SHI-248 S2: one Governor action per recipient, no MultiSend/delegatecall. */
export const MAX_PAY_ROWS = 20;

export type TreasuryActionKind = "allowDestination" | "spend";

/** One Governor action. `inner` is the call the Safe will execute (what the guard and `isSafeTxAllowed` see). */
export type TreasuryAction = {
  kind: TreasuryActionKind;
  target: Address;
  value: bigint;
  data: Hex;
  summary: string;
  row?: number;
  inner?: { to: Address; data: Hex };
};

/**
 * Wraps an inner call in `Safe.execTransaction` with the Timelock's pre-validated signature, the same encoding as
 * `TreasuryAdapter._buildSafeExecTx` but without its `isSafeTxAllowed` revert (see `createSafeWrapReader`), so a destination or
 * call that is not allowed yet (the batched "allow destination + pay" proposal, `redeem` before `setCallAllowed`) still assembles.
 */
export type SafeWrapReader = {
  buildSafeExecTx(to: Address, value: bigint, data: Hex): Promise<{ target: Address; value: bigint; data: Hex }>;
};

// The community token is the ERC-20 the treasury moves and redeems; both functions exist in its compiled ABI.
const TOKEN_ABI = communityTokenArtifact.abi as Abi;
const ROUTER_ABI = revenueRouterArtifact.abi as Abi;
/** `IInvestmentVaultAdapter` is not a deployed module, so its two functions live in a small JSON ABI. */
export const VAULT_ADAPTER_ABI = vaultAdapterAbi as Abi;

async function wrap(reader: SafeWrapReader, to: Address, data: Hex, summary: string, row?: number): Promise<TreasuryAction> {
  const wrapped = await reader.buildSafeExecTx(to, 0n, data);
  return { kind: "spend", target: wrapped.target, value: wrapped.value, data: wrapped.data, summary, row, inner: { to, data } };
}

export type PayInput = {
  adapter: Address;
  token: Address;
  rows: ReadonlyArray<{ to: Address; amount: bigint }>;
  /** Destinations to allowlist first (batched "allow destination + pay"); every one must be paid by a row. */
  newDestinations?: readonly Address[];
  labels?: SummaryLabels;
};

export async function buildPayActions(reader: SafeWrapReader, input: PayInput): Promise<TreasuryAction[]> {
  const { rows } = input;
  if (rows.length === 0) throw new TreasuryFormError("recipientsRequired");
  if (rows.length > MAX_PAY_ROWS) throw new TreasuryFormError("maxRows", { max: MAX_PAY_ROWS });
  if (rows.some((r) => r.amount <= 0n)) throw new TreasuryFormError("amountPositive");

  const pending = [...new Set((input.newDestinations ?? []).map((d) => d.toLowerCase()))];
  const paid = new Set(rows.map((r) => r.to.toLowerCase()));
  if (pending.some((d) => !paid.has(d))) throw new TreasuryFormError("newDestinationUnpaid");

  const actions: TreasuryAction[] = [];
  for (const dest of input.newDestinations ? dedupe(input.newDestinations) : []) {
    actions.push({
      kind: "allowDestination",
      target: input.adapter,
      value: 0n,
      data: encodeFunctionData({ abi: treasuryAdapterArtifact.abi, functionName: "setDestinationAllowed", args: [dest, true] } as never),
      summary: fillTemplate(tpl(input.labels).allowDestination, { to: dest }),
    });
  }
  for (const [index, row] of rows.entries()) {
    const data = encodeFunctionData({ abi: TOKEN_ABI, functionName: "transfer", args: [row.to, row.amount] });
    actions.push(await wrap(reader, input.token, data, fillTemplate(tpl(input.labels).pay, { amount: fmt(input.labels)(input.token, row.amount), to: row.to }), index));
  }
  return actions;
}

function dedupe(list: readonly Address[]): Address[] {
  const seen = new Set<string>();
  return list.filter((a) => (seen.has(a.toLowerCase()) ? false : (seen.add(a.toLowerCase()), true)));
}

/** D3: the Safe redeems community tokens for USDC through the registered allowed call `CommunityToken.redeem(uint256)`. */
export async function buildRedeemAction(reader: SafeWrapReader, input: { communityToken: Address; amount: bigint; labels?: SummaryLabels }): Promise<TreasuryAction> {
  if (input.amount <= 0n) throw new TreasuryFormError("amountPositive");
  const data = encodeFunctionData({ abi: TOKEN_ABI, functionName: "redeem", args: [input.amount] });
  return wrap(reader, input.communityToken, data, fillTemplate(tpl(input.labels).redeem, { amount: fmt(input.labels)(input.communityToken, input.amount) }));
}

/** D3: bring revenue into the Safe. `to` is fixed to the Safe (the adapter rejects anything else). */
export async function buildRouterWithdrawAction(
  reader: SafeWrapReader,
  input: { router: Address; token: Address; amount: bigint; safe: Address; labels?: SummaryLabels }
): Promise<TreasuryAction> {
  if (input.amount <= 0n) throw new TreasuryFormError("amountPositive");
  const data = encodeFunctionData({ abi: ROUTER_ABI, functionName: "withdrawTreasury", args: [input.token, input.amount, input.safe] });
  return wrap(reader, input.router, data, fillTemplate(tpl(input.labels).routerWithdraw, { amount: fmt(input.labels)(input.token, input.amount) }));
}

export type VaultInput =
  | { mode: "deposit"; adapter: Address; token: Address; amount: bigint; params: Hex; labels?: SummaryLabels }
  | { mode: "withdraw"; adapter: Address; token: Address; amount: bigint; to: Address; params: Hex; labels?: SummaryLabels };

export async function buildVaultAction(reader: SafeWrapReader, input: VaultInput): Promise<TreasuryAction> {
  if (input.amount <= 0n) throw new TreasuryFormError("amountPositive");
  const data =
    input.mode === "deposit"
      ? encodeFunctionData({ abi: VAULT_ADAPTER_ABI, functionName: "deposit", args: [input.token, input.amount, input.params] })
      : encodeFunctionData({ abi: VAULT_ADAPTER_ABI, functionName: "withdraw", args: [input.token, input.amount, input.to, input.params] });
  return wrap(reader, input.adapter, data, fillTemplate(input.mode === "deposit" ? tpl(input.labels).vaultDeposit : tpl(input.labels).vaultWithdraw, { amount: fmt(input.labels)(input.token, input.amount) }));
}
