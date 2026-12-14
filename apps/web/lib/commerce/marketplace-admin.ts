import { isAddress, zeroAddress } from "viem";

import { parseTokenAmount } from "../economy/token-member";

const ZERO = "0x0000000000000000000000000000000000000000";

export type MarketplaceConfig = { active: boolean; communityToken: string; revenueRouter: string; commerceDisputes: string };
export type MarketplaceMissing = "active" | "communityToken" | "revenueRouter" | "commerceDisputes";

const isSet = (address: string) => Boolean(address) && address.toLowerCase() !== ZERO;

/** Settings an admin still has to apply before purchases, settlement and disputes work end to end. */
export function marketplaceReadiness(config: MarketplaceConfig): MarketplaceMissing[] {
  const missing: MarketplaceMissing[] = [];
  if (!config.active) missing.push("active");
  if (!isSet(config.communityToken)) missing.push("communityToken");
  if (!isSet(config.revenueRouter)) missing.push("revenueRouter");
  if (!isSet(config.commerceDisputes)) missing.push("commerceDisputes");
  return missing;
}

/** Marketplace.createOffer args for a GENERIC offer: 7 args, no payment-token fields (the community token is the only one). */
export function buildCreateOfferArgs(input: { basePrice: bigint; operator: `0x${string}`; metadataURI: string }) {
  return [0, zeroAddress, 0n, input.basePrice, 0n, input.operator, input.metadataURI] as const;
}

/** Marketplace.updateOffer(offerId, active, basePrice): a zero price keeps the current one. */
export function buildOfferUpdateArgs(input: { offerId: bigint; active: boolean; basePrice?: bigint }) {
  return [input.offerId, input.active, input.basePrice ?? 0n] as const;
}

export type OfferFormResult =
  | { ok: true; value: { basePrice: bigint; operator: `0x${string}`; metadataURI: string } }
  | { ok: false; reason: "price" | "operator" };

export function parseOfferForm(input: { price: string; operator: string; metadataURI: string }, decimals: number): OfferFormResult {
  const basePrice = parseTokenAmount(input.price, decimals);
  if (basePrice === null) return { ok: false, reason: "price" };
  const operator = input.operator.trim();
  if (!isAddress(operator) || operator.toLowerCase() === zeroAddress) return { ok: false, reason: "operator" };
  return { ok: true, value: { basePrice, operator: operator as `0x${string}`, metadataURI: input.metadataURI.trim() } };
}
