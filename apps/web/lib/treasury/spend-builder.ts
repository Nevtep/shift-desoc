import { encodeFunctionData, type Abi, type Address, type Hex } from "viem";

import communityTokenArtifact from "../../abis/CommunityToken.json" assert { type: "json" };
import revenueRouterArtifact from "../../abis/RevenueRouter.json" assert { type: "json" };
import treasuryAdapterArtifact from "../../abis/TreasuryAdapter.json" assert { type: "json" };
import vaultAdapterAbi from "./vault-adapter.abi.json" assert { type: "json" };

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
 * The only on-chain read the builders need: `TreasuryAdapter.buildSafeExecTx(to, value, data)`, which wraps an inner call in
 * `Safe.execTransaction` with the Timelock's pre-validated signature. Inner calldata is encoded locally so a destination
 * that is not allowed yet (the batched "allow destination + pay" proposal) never makes a builder revert.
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
  /** Display symbol for summaries. */
  symbol?: string;
};

export async function buildPayActions(reader: SafeWrapReader, input: PayInput): Promise<TreasuryAction[]> {
  const { rows } = input;
  if (rows.length === 0) throw new Error("At least one recipient is required");
  if (rows.length > MAX_PAY_ROWS) throw new Error(`At most ${MAX_PAY_ROWS} recipients per proposal`);
  if (rows.some((r) => r.amount <= 0n)) throw new Error("Amounts must be greater than zero");

  const pending = [...new Set((input.newDestinations ?? []).map((d) => d.toLowerCase()))];
  const paid = new Set(rows.map((r) => r.to.toLowerCase()));
  if (pending.some((d) => !paid.has(d))) throw new Error("A new destination must be paid by at least one row");

  const actions: TreasuryAction[] = [];
  for (const dest of input.newDestinations ? dedupe(input.newDestinations) : []) {
    actions.push({
      kind: "allowDestination",
      target: input.adapter,
      value: 0n,
      data: encodeFunctionData({ abi: treasuryAdapterArtifact.abi, functionName: "setDestinationAllowed", args: [dest, true] } as never),
      summary: `Allow destination ${dest}`,
    });
  }
  for (const [index, row] of rows.entries()) {
    const data = encodeFunctionData({ abi: TOKEN_ABI, functionName: "transfer", args: [row.to, row.amount] });
    actions.push(await wrap(reader, input.token, data, `Pay ${row.amount.toString()} ${input.symbol ?? input.token} to ${row.to}`, index));
  }
  return actions;
}

function dedupe(list: readonly Address[]): Address[] {
  const seen = new Set<string>();
  return list.filter((a) => (seen.has(a.toLowerCase()) ? false : (seen.add(a.toLowerCase()), true)));
}

/** D3: the Safe redeems community tokens for USDC through the registered allowed call `CommunityToken.redeem(uint256)`. */
export async function buildRedeemAction(reader: SafeWrapReader, input: { communityToken: Address; amount: bigint }): Promise<TreasuryAction> {
  if (input.amount <= 0n) throw new Error("Amount must be greater than zero");
  const data = encodeFunctionData({ abi: TOKEN_ABI, functionName: "redeem", args: [input.amount] });
  return wrap(reader, input.communityToken, data, `Redeem ${input.amount.toString()} community tokens to USDC`);
}

/** D3: bring revenue into the Safe. `to` is fixed to the Safe (the adapter rejects anything else). */
export async function buildRouterWithdrawAction(
  reader: SafeWrapReader,
  input: { router: Address; token: Address; amount: bigint; safe: Address }
): Promise<TreasuryAction> {
  if (input.amount <= 0n) throw new Error("Amount must be greater than zero");
  const data = encodeFunctionData({ abi: ROUTER_ABI, functionName: "withdrawTreasury", args: [input.token, input.amount, input.safe] });
  return wrap(reader, input.router, data, `Withdraw ${input.amount.toString()} from the revenue router into the Safe`);
}

export type VaultInput =
  | { mode: "deposit"; adapter: Address; token: Address; amount: bigint; params: Hex }
  | { mode: "withdraw"; adapter: Address; token: Address; amount: bigint; to: Address; params: Hex };

export async function buildVaultAction(reader: SafeWrapReader, input: VaultInput): Promise<TreasuryAction> {
  if (input.amount <= 0n) throw new Error("Amount must be greater than zero");
  const data =
    input.mode === "deposit"
      ? encodeFunctionData({ abi: VAULT_ADAPTER_ABI, functionName: "deposit", args: [input.token, input.amount, input.params] })
      : encodeFunctionData({ abi: VAULT_ADAPTER_ABI, functionName: "withdraw", args: [input.token, input.amount, input.to, input.params] });
  return wrap(reader, input.adapter, data, `Vault ${input.mode} ${input.amount.toString()}`);
}
