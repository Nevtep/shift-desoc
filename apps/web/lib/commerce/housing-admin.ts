const BPS = 10_000n;

/** cancellationPolicyBps is a refund percentage in bps (0 = use the default tiers). */
export function validateCancellationBps(bps: bigint): boolean {
  return bps >= 0n && bps <= BPS;
}

/**
 * Marketplace.createOffer args for a HOUSING unit: kind 1, the unit's own nightly price is used by
 * HousingManager.quote (basePrice is ignored), stablecoin only, no community-token discount.
 */
export function buildHousingOfferArgs(input: { housing: `0x${string}`; unitId: bigint; stablecoin: `0x${string}`; metadataURI: string }) {
  return [1, input.housing, input.unitId, 0n, input.stablecoin, false, true, 0n, input.stablecoin, 0n, input.metadataURI] as const;
}
