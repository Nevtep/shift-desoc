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
