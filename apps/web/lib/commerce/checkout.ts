import { encodeFunctionData, erc20Abi, toHex, type Abi } from "viem";

import { isUserRejection } from "../admin/write-surface";
import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };

const MARKETPLACE_ABI = marketplaceArtifact.abi as Abi;

export type CheckoutBlock =
  | "wallet-disconnected"
  | "loading"
  | "offer-inactive"
  | "community-inactive"
  | "paused"
  | "insufficient-usdc"
  | "max-supply";

export type CheckoutInput = {
  /** Offer price in community-token base units; the token is minted 1:1 from USDC, so it is also the USDC amount. */
  price: bigint;
  usdcBalance: bigint | null;
  allowance: bigint | null;
  offerActive: boolean;
  communityActive: boolean;
  tokenPaused: boolean;
  marketplacePaused: boolean;
  /** `maxSupply - totalSupply`; null when unknown (not a blocker). */
  supplyRoom: bigint | null;
  walletConnected: boolean;
};

export type CheckoutPlan = { needsApproval: boolean; mintedTokens: bigint; usdcToMove: bigint; blocked: CheckoutBlock | null };

/** Marketplace.purchaseWithBacking: one USDC approval (if short) then a single mint+pay call. */
export function planCheckout(input: CheckoutInput): CheckoutPlan {
  const blocked = ((): CheckoutBlock | null => {
    if (!input.walletConnected) return "wallet-disconnected";
    if (input.usdcBalance === null || input.allowance === null) return "loading";
    if (!input.offerActive) return "offer-inactive";
    if (!input.communityActive) return "community-inactive";
    if (input.tokenPaused || input.marketplacePaused) return "paused";
    if (input.usdcBalance < input.price) return "insufficient-usdc";
    if (input.supplyRoom !== null && input.supplyRoom < input.price) return "max-supply";
    return null;
  })();
  return {
    needsApproval: input.allowance === null || input.allowance < input.price,
    mintedTokens: input.price,
    usdcToMove: input.price,
    blocked,
  };
}

export type CheckoutCall = { to: `0x${string}`; data: `0x${string}` };

/** The ordered calls: `approve(USDC -> marketplace, price)` when needed, then `purchaseWithBacking(offerId, params, price)`. */
export function buildCheckoutCalls(input: {
  usdc: `0x${string}`;
  marketplace: `0x${string}`;
  offerId: bigint;
  params: `0x${string}`;
  price: bigint;
  needsApproval: boolean;
}): CheckoutCall[] {
  const calls: CheckoutCall[] = [];
  if (input.needsApproval) {
    calls.push({ to: input.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [input.marketplace, input.price] }) });
  }
  calls.push({
    to: input.marketplace,
    data: encodeFunctionData({ abi: MARKETPLACE_ABI, functionName: "purchaseWithBacking", args: [input.offerId, input.params, input.price] }),
  });
  return calls;
}

type Capabilities = Record<string, { atomic?: { status?: string }; atomicBatch?: { supported?: boolean } } | undefined> | null | undefined;

/** EIP-5792 `wallet_getCapabilities` result: does the wallet execute a batch atomically on this chain? */
export function supportsBatching(capabilities: Capabilities, chainId: number): boolean {
  const entry = capabilities?.[toHex(chainId)];
  if (!entry) return false;
  const status = entry.atomic?.status;
  return status === "supported" || status === "ready" || entry.atomicBatch?.supported === true;
}

export type WalletRequest = (args: { method: string; params?: unknown }) => Promise<unknown>;

/** One `wallet_sendCalls` with `atomicRequired`; returns the batch id. */
export async function sendBatchedCalls(request: WalletRequest, input: { from: `0x${string}`; chainId: number; calls: CheckoutCall[] }): Promise<string> {
  const result = await request({
    method: "wallet_sendCalls",
    params: [
      {
        version: "2.0.0",
        from: input.from,
        chainId: toHex(input.chainId),
        atomicRequired: true,
        calls: input.calls.map((c) => ({ to: c.to, data: c.data, value: "0x0" })),
      },
    ],
  });
  return typeof result === "string" ? result : String((result as { id?: string }).id ?? "");
}

type CallsStatus = { status?: number | string; receipts?: Array<{ status?: string }> } | null | undefined;

/**
 * Waits for an EIP-5792 batch to be mined via `wallet_getCallsStatus` (numeric v2 and legacy string codes).
 * Resolves once confirmed with no reverted receipt; rejects on failure/revert or when the attempt budget runs out.
 */
export async function waitForCallsStatus(
  request: WalletRequest,
  id: string,
  options: { intervalMs?: number; maxAttempts?: number; sleep?: (ms: number) => Promise<unknown> } = {}
): Promise<void> {
  const { intervalMs = 1500, maxAttempts = 80, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)) } = options;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const result = (await request({ method: "wallet_getCallsStatus", params: [id] })) as CallsStatus;
    const status = result?.status;
    const confirmed = status === 200 || (typeof status === "string" && /^confirmed$/i.test(status));
    const pending = status === undefined || status === 100 || (typeof status === "string" && /^pending$/i.test(status));
    if (confirmed) {
      if (result?.receipts?.some((r) => r.status === "0x0")) throw new Error("Batched calls reverted");
      return;
    }
    if (!pending) throw new Error(`Batched calls failed (status ${String(status)})`);
    await sleep(intervalMs);
  }
  throw new Error("Timed out waiting for the batched calls");
}

export type CheckoutErrorKey = "offer-inactive" | "community-inactive" | "paused" | "insufficient-usdc" | "price-changed" | "max-supply" | "routing-unavailable" | "rejected" | "unknown";

function collect(error: unknown, depth = 0): string {
  if (depth > 4 || error === null || error === undefined) return "";
  if (typeof error === "string") return error;
  if (typeof error !== "object") return "";
  const e = error as { name?: unknown; message?: unknown; shortMessage?: unknown; data?: unknown; cause?: unknown };
  const data = e.data && typeof e.data === "object" ? (e.data as { errorName?: unknown }).errorName : "";
  return [e.name, e.shortMessage, e.message, data, collect(e.cause, depth + 1)].filter((x) => typeof x === "string").join(" ");
}

/** Maps a simulation/wallet failure to a stable key; the UI renders the localized text. */
export function mapCheckoutError(error: unknown): CheckoutErrorKey {
  const text = collect(error);
  if (isUserRejection(error)) return "rejected";
  if (/UserRejected|User rejected|User denied|rejected the request/i.test(text)) return "rejected";
  if (/OfferNotActive/i.test(text)) return "offer-inactive";
  if (/CommunityNotActive/i.test(text)) return "community-inactive";
  if (/EnforcedPause|Pausable|paused/i.test(text)) return "paused";
  if (/PriceAboveMax/i.test(text)) return "price-changed";
  if (/MaxSupplyExceeded/i.test(text)) return "max-supply";
  if (/RoutingUnavailable/i.test(text)) return "routing-unavailable";
  if (/InsufficientBalance|insufficient (funds|balance)/i.test(text)) return "insufficient-usdc";
  return "unknown";
}
