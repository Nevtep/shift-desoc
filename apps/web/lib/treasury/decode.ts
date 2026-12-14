import { decodeFunctionData, type Address, type Hex } from "viem";

import communityTokenArtifact from "../../abis/CommunityToken.json" assert { type: "json" };
import revenueRouterArtifact from "../../abis/RevenueRouter.json" assert { type: "json" };
import adapterArtifact from "../../abis/TreasuryAdapter.json" assert { type: "json" };
import guardArtifact from "../../abis/TreasuryPolicyGuard.json" assert { type: "json" };
import safeArtifact from "../../abis/ISafe.json" assert { type: "json" };
import type { WindowState } from "./limits";
import { VAULT_ADAPTER_ABI } from "./spend-builder";

export type DecodedTreasuryAction =
  | { kind: "pay"; token: Address; to: Address; amount: bigint }
  | { kind: "redeem"; communityToken: Address; amount: bigint }
  | { kind: "routerWithdraw"; router: Address; token: Address; amount: bigint; to: Address }
  | { kind: "vaultDeposit"; adapter: Address; token: Address; amount: bigint }
  | { kind: "vaultWithdraw"; adapter: Address; token: Address; amount: bigint; to: Address }
  | { kind: "allowDestination"; destination: Address; allowed: boolean }
  | { kind: "unpause" }
  | { kind: "announceAdminOp"; opHash: Hex }
  | { kind: "cancelAdminOp"; opHash: Hex }
  | { kind: "safeCall"; to: Address; selector: Hex }
  | { kind: "unknown"; target: Address; selector: Hex | null };

export type DecodeContext = { safe: Address; adapter: Address; guard?: Address | null; communityToken?: Address | null };

const SAFE_ABI = safeArtifact.abi as never;
const ADAPTER_ABI = adapterArtifact.abi as never;
const GUARD_ABI = guardArtifact.abi as never;
const TOKEN_ABI = communityTokenArtifact.abi as never;
const ROUTER_ABI = revenueRouterArtifact.abi as never;

const eq = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

function tryDecode<T>(abi: unknown, data: Hex): T | null {
  try {
    return decodeFunctionData({ abi: abi as never, data }) as unknown as T;
  } catch {
    return null;
  }
}

type Decoded = { functionName: string; args: readonly unknown[] };

/** Decodes the inner call a Safe executes. */
function decodeInner(to: Address, data: Hex, ctx: DecodeContext): DecodedTreasuryAction {
  const selector = data.length >= 10 ? (data.slice(0, 10) as Hex) : null;
  const token = tryDecode<Decoded>(TOKEN_ABI, data);
  if (token?.functionName === "transfer") return { kind: "pay", token: to, to: token.args[0] as Address, amount: token.args[1] as bigint };
  if (token?.functionName === "redeem" && (!ctx.communityToken || eq(ctx.communityToken, to))) {
    return { kind: "redeem", communityToken: to, amount: token.args[0] as bigint };
  }
  const router = tryDecode<Decoded>(ROUTER_ABI, data);
  if (router?.functionName === "withdrawTreasury") {
    return { kind: "routerWithdraw", router: to, token: router.args[0] as Address, amount: router.args[1] as bigint, to: router.args[2] as Address };
  }
  const vault = tryDecode<Decoded>(VAULT_ADAPTER_ABI, data);
  if (vault?.functionName === "deposit") return { kind: "vaultDeposit", adapter: to, token: vault.args[0] as Address, amount: vault.args[1] as bigint };
  if (vault?.functionName === "withdraw") {
    return { kind: "vaultWithdraw", adapter: to, token: vault.args[0] as Address, amount: vault.args[1] as bigint, to: vault.args[2] as Address };
  }
  return selector ? { kind: "safeCall", to, selector } : { kind: "unknown", target: to, selector: null };
}

/** SHI-248 S8: decoded treasury actions instead of raw calldata. Anything it cannot decode is `unknown`, never guessed. */
export function decodeTreasuryAction(action: { target: Address; data: Hex }, ctx: DecodeContext): DecodedTreasuryAction {
  const selector = action.data.length >= 10 ? (action.data.slice(0, 10) as Hex) : null;
  if (eq(action.target, ctx.safe)) {
    const outer = tryDecode<{ functionName: string; args: readonly unknown[] }>(SAFE_ABI, action.data);
    if (outer?.functionName === "execTransaction") {
      const to = outer.args[0] as Address;
      const inner = outer.args[2] as Hex;
      // Only a plain, zero-value Call is the pay/redeem/... the guard reasons about; a DelegateCall or a value-carrying
      // call is never labeled as a known action, whatever calldata it carries.
      const plainCall = Number(outer.args[3]) === 0 && (outer.args[1] as bigint) === 0n;
      if (!plainCall) return inner.length >= 10 ? { kind: "safeCall", to, selector: inner.slice(0, 10) as Hex } : { kind: "unknown", target: to, selector: null };
      return decodeInner(to, inner, ctx);
    }
  }
  if (eq(action.target, ctx.adapter)) {
    const call = tryDecode<{ functionName: string; args: readonly unknown[] }>(ADAPTER_ABI, action.data);
    if (call?.functionName === "setDestinationAllowed") return { kind: "allowDestination", destination: call.args[0] as Address, allowed: call.args[1] as boolean };
  }
  if (eq(action.target, ctx.guard)) {
    const call = tryDecode<{ functionName: string; args: readonly unknown[] }>(GUARD_ABI, action.data);
    if (call?.functionName === "unpause") return { kind: "unpause" };
    if (call?.functionName === "announceAdminOp") return { kind: "announceAdminOp", opHash: call.args[0] as Hex };
    if (call?.functionName === "cancelAdminOp") return { kind: "cancelAdminOp", opHash: call.args[0] as Hex };
  }
  return { kind: "unknown", target: action.target, selector };
}

/** Resulting window usage of one spend, only when the window is active and baselined. */
export function projectWindowUsage(window: WindowState, amount: bigint): { resultingSpent: bigint; cap: bigint; exceeds: boolean } | null {
  if (window.kind !== "active" || !window.started || window.expired) return null;
  const resultingSpent = window.spent + amount;
  return { resultingSpent, cap: window.cap, exceeds: resultingSpent > window.cap };
}
