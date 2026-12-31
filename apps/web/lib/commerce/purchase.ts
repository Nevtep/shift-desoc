import { encodeAbiParameters } from "viem";

export type PurchasePlan = {
  /** Why the purchase cannot start; null when it can. */
  blocked: "noWallet" | "noPrice" | "insufficientBalance" | "storePaused" | "communityInactive" | "offerInactive" | null;
  needsApproval: boolean;
};

/**
 * Pure checkout decision from the on-chain facts: the buyer pays in the store's stablecoin, so the only
 * extra step is an ERC-20 approval for the Marketplace.
 */
export function planPurchase(input: {
  price: bigint | null;
  balance: bigint | null;
  allowance: bigint | null;
  offerActive: boolean;
  communityActive: boolean;
  storePaused: boolean;
  walletConnected: boolean;
}): PurchasePlan {
  const needsApproval = input.price !== null && (input.allowance ?? 0n) < input.price;
  const blocked = !input.walletConnected
    ? "noWallet"
    : input.price === null || input.price === 0n
      ? "noPrice"
      : !input.offerActive
        ? "offerInactive"
        : !input.communityActive
          ? "communityInactive"
          : input.storePaused
            ? "storePaused"
            : input.balance !== null && input.balance < input.price
              ? "insufficientBalance"
              : null;
  return { blocked, needsApproval };
}

/** HousingManager reads `(uint64 checkIn, uint64 checkOut)` from the purchase params. */
export function encodeHousingParams(checkIn: number, checkOut: number): `0x${string}` {
  if (!Number.isInteger(checkIn) || !Number.isInteger(checkOut) || checkIn <= 0 || checkOut <= checkIn) {
    throw new Error("invalid stay dates");
  }
  return encodeAbiParameters([{ type: "uint64" }, { type: "uint64" }], [BigInt(checkIn), BigInt(checkOut)]);
}

/** Unix seconds (UTC midnight) of a `YYYY-MM-DD` date; null when it is not a valid date. */
export function dateToUnix(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}
